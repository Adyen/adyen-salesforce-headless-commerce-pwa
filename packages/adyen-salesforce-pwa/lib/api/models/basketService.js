import {createShopperBasketsClient} from '../helpers/basketHelper.js'
import {
    DEFAULT_SHIPMENT_ID,
    ERROR_MESSAGE,
    PAYMENT_METHOD_TYPES,
    PAYMENT_METHODS
} from '../../utils/constants.mjs'
import {getCardType} from '../../utils/getCardType.mjs'
import {convertCurrencyValueToMajorUnits} from '../../utils/parsers.mjs'
import {mapCustomFields} from '../utils/customFieldUtils.js'
import Logger from '../models/logger'
import {AdyenError} from './AdyenError'

/**
 * A service for managing basket state and interactions with the ShopperBaskets API.
 * It centralizes basket modifications and automatically refreshes the request context
 * to prevent stale state.
 */
export class BasketService {
    /**
     * @constructor
     * @param {object} adyenContext - The request context from `res.locals.adyen`.
     * @param {object} res - The Express response object, used to update the context.
     */
    constructor(adyenContext, res) {
        this.adyenContext = adyenContext
        this.res = res
        this.shopperBaskets = createShopperBasketsClient(
            adyenContext.authorization,
            adyenContext.siteId,
            adyenContext.locale
        )
    }

    /**
     * Updates the basket in the shared request context.
     * @param {object} updatedBasket - The new basket object from an API response.
     * @private
     */
    _updateContext(updatedBasket) {
        // Merge into the existing basket rather than replacing it, so that fields
        // not returned by a given SFCC API (e.g. c_orderNo, basketId, currency missing
        // from addPaymentInstrumentToBasket for co-branded cards) are preserved.
        this.res.locals.adyen.basket = {
            ...this.res.locals.adyen.basket,
            ...updatedBasket
        }
    }

    /**
     * Updates a basket with the given data.
     * @param {object} data - The data to be saved to the basket's custom attributes.
     * @returns {Promise<object>} A promise that resolves to the updated basket object.
     */
    async update(data) {
        const updatedBasket = await this.shopperBaskets.updateBasket({
            body: data,
            parameters: {basketId: this.adyenContext.basket.basketId}
        })
        this._updateContext(updatedBasket)
        return updatedBasket
    }

    /**
     * Adds a product item to the specified basket and returns the updated basket.
     * @param {string} basketId
     * @param {{productId: string, quantity: number, optionItems?: Array, inventoryId?: string}} item
     * @returns {Promise<object>}
     */
    async addProductToBasket(basketId, item) {
        if (!basketId || !item?.id || !item?.quantity) {
            throw new AdyenError(ERROR_MESSAGE.INVALID_PARAMS)
        }

        const requestBody = {
            productId: item.id,
            quantity: item.quantity,
            ...(item.optionItems && {
                optionItems: Array.isArray(item.optionItems) ? item.optionItems : [item.optionItems]
            }),
            ...(item.inventoryId && {inventoryId: item.inventoryId})
        }

        const updatedBasket = await this.shopperBaskets.addItemToBasket({
            parameters: {basketId},
            body: [requestBody]
        })
        if (this.adyenContext?.basket?.basketId === basketId) {
            this._updateContext(updatedBasket)
        }
        return updatedBasket
    }

    /**
     * Adds a payment instrument to the current basket.
     * @param {object} amount - The amount included in the payment request. Should have value and currency
     * @param {object} paymentMethod - The payment method object. Should have type and brand.
     * @param {Array<{field: string, value: *}>} customFields - Array of custom fields to add to the payment instrument.
     * @returns {Promise<object>} A promise that resolves to the updated basket object.
     */
    async addPaymentInstrument(amount, paymentMethod, customFields = []) {
        if (!amount || !paymentMethod) {
            const missing = []
            if (!amount) missing.push('amount')
            if (!paymentMethod) missing.push('paymentMethod')
            const errorMessage = `${ERROR_MESSAGE.ADD_PAYMENT_INSTRUMENTS}: ${missing.join(', ')}`
            Logger.error('addPaymentInstrument', errorMessage)
            throw new AdyenError(errorMessage)
        }
        const cardType = getCardType(paymentMethod?.brand || paymentMethod?.srcScheme)
        const isCardPayment = paymentMethod?.type === PAYMENT_METHOD_TYPES.CREDIT_CARD && !!cardType
        const isPosPayment = paymentMethod?.type === PAYMENT_METHODS.ADYEN_POS

        const paymentMethodId = isCardPayment
            ? PAYMENT_METHODS.CREDIT_CARD
            : isPosPayment
              ? PAYMENT_METHODS.ADYEN_POS
              : PAYMENT_METHODS.ADYEN_COMPONENT

        const paymentInstrumentReq = {
            body: {
                amount: convertCurrencyValueToMajorUnits(amount?.value, amount?.currency),
                paymentMethodId,
                paymentCard: {
                    cardType: isCardPayment ? cardType : paymentMethod?.type
                },
                ...mapCustomFields(customFields),
                c_paymentMethodType: paymentMethod?.type,
                ...((paymentMethod?.brand || paymentMethod?.srcScheme) && {
                    c_paymentMethodBrand: paymentMethod?.brand || paymentMethod?.srcScheme
                })
            },
            parameters: {
                basketId: this.adyenContext.basket.basketId
            }
        }
        const existingInstrumentIds = new Set(
            this.adyenContext.basket.paymentInstruments?.map((pi) => pi.paymentInstrumentId)
        )
        const updatedBasket =
            await this.shopperBaskets.addPaymentInstrumentToBasket(paymentInstrumentReq)
        // The SDK returns SFCC error documents instead of throwing, and some successful
        // responses omit basket metadata, so verify the new instrument itself.
        const hasNewInstrument =
            Array.isArray(updatedBasket?.paymentInstruments) &&
            updatedBasket.paymentInstruments.some(
                (pi) =>
                    pi.paymentInstrumentId &&
                    !existingInstrumentIds.has(pi.paymentInstrumentId) &&
                    pi.paymentMethodId === paymentMethodId
            )
        if (!hasNewInstrument) {
            const sfccError = [
                updatedBasket?.title,
                updatedBasket?.detail,
                updatedBasket?.type,
                updatedBasket?.fault?.message
            ]
                .filter(Boolean)
                .join(' | ')
            Logger.error(
                'addPaymentInstrument',
                `SFCC did not create a payment instrument for ${paymentMethodId}` +
                    (sfccError ? `: ${sfccError}` : '')
            )
            throw new AdyenError(ERROR_MESSAGE.ADD_PAYMENT_INSTRUMENTS, 502)
        }
        Logger.info(
            'addPaymentInstrument',
            `c_orderNo in addPaymentInstrumentToBasket response: ${updatedBasket?.c_orderNo || 'MISSING'}`
        )
        this._updateContext(updatedBasket)
        return updatedBasket
    }

    /**
     * Updates the basket with shopper's address and customer information for express payments.
     * @param {object} data - The data from the client.
     * @returns {Promise<object>} A promise that resolves to the updated basket object.
     */
    async addShopperData(data) {
        const {basket, customerId} = this.adyenContext
        // The recipient can be someone other than the payer, e.g. for a gift paid with PayPal
        const shippingName = data.recipient?.firstName
            ? data.recipient
            : {
                  firstName: data.profile.firstName,
                  fullName: `${data.profile.firstName} ${data.profile.lastName}`,
                  lastName: data.profile.lastName
              }

        // Execute updates sequentially to ensure each operates on the latest basket state
        let updatedBasket = await this.shopperBaskets.updateShippingAddressForShipment({
            body: {
                address1: data.deliveryAddress.street,
                city: data.deliveryAddress.city,
                countryCode: data.deliveryAddress.country,
                postalCode: data.deliveryAddress.postalCode,
                stateCode: data.deliveryAddress.stateOrProvince,
                firstName: shippingName.firstName,
                fullName: shippingName.fullName,
                lastName: shippingName.lastName,
                phone: data.profile.phone
            },
            parameters: {
                basketId: basket.basketId,
                shipmentId: DEFAULT_SHIPMENT_ID
            }
        })

        updatedBasket = await this.shopperBaskets.updateBillingAddressForBasket({
            body: {
                address1: data.billingAddress.street,
                city: data.billingAddress.city,
                countryCode: data.billingAddress.country,
                postalCode: data.billingAddress.postalCode,
                stateCode: data.billingAddress.stateOrProvince,
                firstName: data.profile.firstName,
                fullName: `${data.profile.firstName} ${data.profile.lastName}`,
                lastName: data.profile.lastName,
                phone: data.profile.phone
            },
            parameters: {
                basketId: basket.basketId
            }
        })

        updatedBasket = await this.shopperBaskets.updateCustomerForBasket({
            body: {customerId, email: data.profile.email},
            parameters: {basketId: basket.basketId}
        })

        this._updateContext(updatedBasket)
        return updatedBasket
    }

    /**
     * Removes all payment instruments from the current basket sequentially.
     * @returns {Promise<object>} A promise that resolves to the final updated basket object.
     */
    async removeAllPaymentInstruments() {
        const {basket} = this.adyenContext
        if (!basket?.paymentInstruments?.length) {
            return basket
        }

        // Sequentially remove instruments to avoid race conditions.
        // The last `remove...` call will return the final state of the basket.
        const finalBasket = await basket.paymentInstruments.reduce(async (lastPromise, p) => {
            await lastPromise // Wait for the previous removal to complete.
            return this.shopperBaskets.removePaymentInstrumentFromBasket({
                parameters: {
                    basketId: this.adyenContext.basket.basketId,
                    paymentInstrumentId: p.paymentInstrumentId
                }
            })
        }, Promise.resolve())

        this._updateContext(finalBasket)
        return finalBasket
    }

    /**
     * Updates the shipping address for the basket's default shipment.
     * @param {object} data - The data from the client, containing deliveryAddress and profile info.
     * @returns {Promise<object>} A promise that resolves to the updated basket object.
     */
    async updateShippingAddress(data) {
        const updatedBasket = await this.shopperBaskets.updateShippingAddressForShipment({
            body: {
                address1: data.deliveryAddress.street,
                city: data.deliveryAddress.city,
                countryCode: data.deliveryAddress.country,
                postalCode: data.deliveryAddress.postalCode,
                stateCode: data.deliveryAddress.stateOrProvince,
                firstName: data.profile.firstName,
                fullName: `${data.profile.firstName} ${data.profile.lastName}`,
                lastName: data.profile.lastName,
                phone: data.profile.phone
            },
            parameters: {
                basketId: this.adyenContext.basket.basketId,
                shipmentId: DEFAULT_SHIPMENT_ID
            }
        })
        this._updateContext(updatedBasket)
        return updatedBasket
    }

    /**
     * Sets the shipping method for the basket's default shipment.
     * @param {string} shippingMethodId - The ID of the shipping method to set.
     * @returns {Promise<object>} A promise that resolves to the updated basket object.
     */
    async setShippingMethod(shippingMethodId) {
        const updatedBasket = await this.shopperBaskets.updateShippingMethodForShipment({
            body: {
                id: shippingMethodId
            },
            parameters: {
                basketId: this.adyenContext.basket.basketId,
                shipmentId: DEFAULT_SHIPMENT_ID
            }
        })
        this._updateContext(updatedBasket)
        return updatedBasket
    }

    /**
     * Removes the shipping address from the basket's default shipment.
     * @returns {Promise<object>} A promise that resolves to the updated basket object.
     */
    async removeShippingAddress() {
        const updatedBasket = await this.shopperBaskets.updateShippingAddressForShipment({
            body: {
                address1: null,
                city: null,
                countryCode: null,
                postalCode: null,
                stateCode: null,
                firstName: null,
                fullName: null,
                lastName: null,
                phone: null
            },
            parameters: {
                basketId: this.adyenContext.basket.basketId,
                shipmentId: DEFAULT_SHIPMENT_ID
            }
        })
        this._updateContext(updatedBasket)
        return updatedBasket
    }
}

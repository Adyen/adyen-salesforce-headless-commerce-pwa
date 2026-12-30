import {ERROR_MESSAGE} from '../../utils/constants.mjs'
import AdyenClientProvider from '../models/adyenClientProvider'
import Logger from '../models/logger'
import {AdyenError} from '../models/AdyenError'
import {
    createCheckoutResponse,
    createPaymentRequestObject,
    isPaymentRefused,
    revertCheckoutState,
    shouldCreateOrderBeforePayment,
    validateBasketPayments,
    isApplePayExpress,
    isGooglePayExpress
} from '../helpers/paymentsHelper.js'
import {
    createOrderUsingOrderNo,
    failOrderAndReopenBasket,
    updateOrderPaymentInstrument
} from '../helpers/orderHelper.js'
import {createIdempotencyKey} from '../utils/paymentUtils'
import {warnForMissingDcapFields} from '../utils/dcapHelper.js'

/**
 * Handles errors that occur during the payment process.
 * When an order was already created, fails the order and reopens the basket.
 * For other flows, reverts basket state.
 * @param {object} res - The Express response object.
 * @param {string|null} orderNo - The order number if an order was created before the payment call.
 * @param {object} [options] - Failure handling options.
 * @param {boolean} [options.isTemporaryBasket=false] - True when the order was created from a
 * temporary (PDP express) basket, in which case the shopper's real cart must not be reopened.
 * @param {boolean} [options.isExpressOrder=false] - True for Apple Pay / Google Pay express, where
 * the shipping address must be cleared so the express button re-mounts on a clean basket.
 * @returns {Promise<string|null>} The new basket ID if the order was failed and basket reopened.
 */
async function handlePaymentError(res, orderNo, options = {}) {
    const {isTemporaryBasket = false, isExpressOrder = false} = options
    try {
        Logger.info('handlePaymentError', 'start')
        const adyenContext = res.locals.adyen
        if (!adyenContext) {
            return null
        }
        if (orderNo) {
            return await failOrderAndReopenBasket(adyenContext, orderNo, {
                reopenBasket: !isTemporaryBasket,
                removeShippingAddress: isExpressOrder
            })
        }
        await revertCheckoutState(adyenContext, 'sendPayments')
    } catch (err) {
        Logger.error('handlePaymentError', err.stack)
    }
    return null
}

/**
 * An Express middleware that handles the /payments request from the client.
 * It orchestrates the payment process by creating a payment request,
 * calling the Adyen API, and handling the response.
 * For every payment except PayPal express and gift cards, the SFCC order is created
 * BEFORE calling Adyen /payments to prevent orphan payments. If the payment fails,
 * the order is failed and the basket is reopened.
 * @param {object} req - The Express request object.
 * @param {object} res - The Express response object.
 * @param {Function} next - The Express next middleware function.
 * @returns {Promise<void>}
 */
async function sendPayments(req, res, next) {
    let preCreatedOrderNo = null
    let isTemporaryBasket = false
    let isExpressOrder = false
    try {
        Logger.info('sendPayments', 'start')
        const {
            body: {data}
        } = req
        const {adyen: adyenContext} = res.locals
        if (!adyenContext) {
            throw new AdyenError(ERROR_MESSAGE.ADYEN_CONTEXT_NOT_FOUND, 500)
        }

        if (isApplePayExpress(data) || isGooglePayExpress(data)) {
            await adyenContext.basketService.addShopperData(data)
        }
        const paymentRequest = await createPaymentRequestObject(data, adyenContext, req)
        Logger.info('sendPayments', 'validateBasketPayments')
        await validateBasketPayments(
            adyenContext,
            paymentRequest.amount,
            paymentRequest.paymentMethod
        )

        if (shouldCreateOrderBeforePayment(data)) {
            isTemporaryBasket = adyenContext.basket?.temporaryBasket === true
            isExpressOrder = isApplePayExpress(data) || isGooglePayExpress(data)
            await adyenContext.basketService.addPaymentInstrument(
                paymentRequest?.amount,
                paymentRequest?.paymentMethod,
                [{field: 'c_cardInstallments', value: paymentRequest?.installments?.value}]
            )
            await createOrderUsingOrderNo(adyenContext)
            preCreatedOrderNo = adyenContext.basket?.c_orderNo
            Logger.info('sendPayments', `pre-created SFCC order: ${preCreatedOrderNo}`)
        }

        warnForMissingDcapFields(paymentRequest)
        const checkout = new AdyenClientProvider(adyenContext).getPaymentsApi()
        const response = await checkout.payments(paymentRequest, {
            idempotencyKey: createIdempotencyKey(paymentRequest)
        })
        Logger.info('sendPayments', `resultCode ${response?.resultCode}`)

        const checkoutResponse = {
            ...createCheckoutResponse(response, adyenContext.basket?.c_orderNo),
            order: response?.order,
            resultCode: response?.resultCode
        }

        if (checkoutResponse.isFinal && !checkoutResponse.isSuccessful) {
            throw new AdyenError(ERROR_MESSAGE.PAYMENT_NOT_SUCCESSFUL, 400, response)
        }

        if (checkoutResponse.isSuccessful && !preCreatedOrderNo) {
            const basketUpdate = {
                c_amount: JSON.stringify(paymentRequest?.amount),
                c_paymentMethod: JSON.stringify(paymentRequest?.paymentMethod)
            }

            if (response?.pspReference) {
                basketUpdate.c_pspReference = response.pspReference
            }

            if (checkoutResponse.action) {
                basketUpdate.c_paymentData = JSON.stringify({
                    merchantReference: checkoutResponse.merchantReference,
                    resultCode: response?.resultCode,
                    timestamp: new Date().toISOString()
                })
            }

            await adyenContext.basketService.update(basketUpdate)
        }

        if (
            !checkoutResponse.isFinal &&
            checkoutResponse.isSuccessful &&
            response?.order?.orderData
        ) {
            await adyenContext.basketService.update({
                c_orderData: JSON.stringify(response.order)
            })
            await adyenContext.basketService.addPaymentInstrument(
                paymentRequest?.amount,
                paymentRequest?.paymentMethod,
                [
                    {field: 'c_pspReference', value: response?.pspReference},
                    {field: 'c_cardInstallments', value: paymentRequest?.installments?.value},
                    {field: 'c_donationToken', value: response?.donationToken}
                ]
            )
        }

        if (
            preCreatedOrderNo &&
            !checkoutResponse.isFinal &&
            checkoutResponse.isSuccessful &&
            response?.pspReference
        ) {
            Logger.info(
                'sendPayments',
                `updateOrderPaymentInstrument with psp reference: ${response?.pspReference}`
            )
            try {
                await updateOrderPaymentInstrument(
                    preCreatedOrderNo,
                    adyenContext.siteId,
                    response.pspReference,
                    {
                        pspReference: response.pspReference,
                        cardInstallments: paymentRequest?.installments?.value,
                        donationToken: response?.donationToken
                    }
                )
            } catch (piErr) {
                Logger.error(
                    'sendPayments',
                    `Failed to update payment instrument on order ${preCreatedOrderNo}: ${piErr.message}`
                )
            }
        }

        if (checkoutResponse.isFinal && checkoutResponse.isSuccessful) {
            if (!preCreatedOrderNo) {
                await adyenContext.basketService.addPaymentInstrument(
                    paymentRequest?.amount,
                    paymentRequest?.paymentMethod,
                    [
                        {field: 'c_pspReference', value: response?.pspReference},
                        {field: 'c_cardInstallments', value: paymentRequest?.installments?.value},
                        {field: 'c_donationToken', value: response?.donationToken}
                    ]
                )
                await createOrderUsingOrderNo(adyenContext)
            } else {
                const pspReference = response?.pspReference || response?.order?.pspReference
                try {
                    await updateOrderPaymentInstrument(
                        preCreatedOrderNo,
                        adyenContext.siteId,
                        pspReference,
                        {
                            pspReference,
                            cardInstallments: paymentRequest?.installments?.value,
                            donationToken: response?.donationToken
                        }
                    )
                } catch (piErr) {
                    Logger.error(
                        'sendPayments',
                        `Failed to update payment instrument on order ${preCreatedOrderNo}: ${piErr.message}`
                    )
                }
            }
            Logger.info('sendPayments', `order confirmed: ${checkoutResponse.merchantReference}`)
        }
        Logger.info('sendPayments', `checkoutResponse ${JSON.stringify(checkoutResponse)}`)

        res.locals.response = checkoutResponse
        return next()
    } catch (err) {
        Logger.error('sendPayments', err.stack)

        // Log Adyen validation errors (422) with full response details
        if (err.statusCode === 422) {
            Logger.error('sendPayments - Adyen validation error', {
                statusCode: err.statusCode,
                errorCode: err.errorCode,
                message: err.message,
                responseBody: err.responseBody
            })
        }

        const newBasketId = await handlePaymentError(res, preCreatedOrderNo, {
            isTemporaryBasket,
            isExpressOrder
        })
        if (newBasketId) {
            err.newBasketId = newBasketId
        }
        if (!preCreatedOrderNo && isPaymentRefused(err)) {
            err.paymentRefused = true
        }
        return next(err)
    }
}

export default sendPayments

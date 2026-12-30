import sendPayments from '../payments'
import {ERROR_MESSAGE, RESULT_CODES} from '../../../utils/constants.mjs'
import {AdyenError} from '../../models/AdyenError'
import * as orderHelper from '../../helpers/orderHelper.js'
import * as paymentsHelper from '../../helpers/paymentsHelper.js'
import AdyenClientProvider from '../../models/adyenClientProvider'
import {warnForMissingDcapFields} from '../../utils/dcapHelper.js'
import {BasketService} from '../../models/basketService.js'
import {createShopperBasketsClient} from '../../helpers/basketHelper.js'

jest.mock('../../helpers/basketHelper.js', () => ({
    ...jest.requireActual('../../helpers/basketHelper.js'),
    createShopperBasketsClient: jest.fn()
}))

let mockPayments = jest.fn()

jest.mock('../../models/logger')

jest.mock('../../models/adyenClientProvider')
jest.mock('../../utils/dcapHelper.js', () => ({
    warnForMissingDcapFields: jest.fn()
}))

jest.mock('../../helpers/paymentsHelper.js', () => {
    const FAILURE = new Set(['Error', 'Refused', 'Cancelled'])
    const SUCCESSFUL = new Set([
        'Authorised',
        'Received',
        'ChallengeShopper',
        'RedirectShopper',
        'IdentifyShopper',
        'PresentToShopper'
    ])
    return {
        createCheckoutResponse: jest.fn((response, orderNo) => {
            const merchantReference = response.merchantReference || orderNo
            if (FAILURE.has(response.resultCode)) {
                return {isFinal: true, isSuccessful: false, merchantReference}
            }
            if (response.action) {
                return {
                    isFinal: false,
                    isSuccessful: true,
                    action: response.action,
                    merchantReference
                }
            }
            if (response.order) {
                const isFinal = response.order.remainingAmount?.value <= 0
                return {
                    isFinal,
                    isSuccessful: SUCCESSFUL.has(response.resultCode),
                    merchantReference
                }
            }
            return {
                isFinal: true,
                isSuccessful: SUCCESSFUL.has(response.resultCode),
                merchantReference
            }
        }),
        isPaymentRefused: (err) => FAILURE.has(err.cause?.resultCode),
        createPaymentRequestObject: jest.fn().mockResolvedValue({
            amount: {value: 1000, currency: 'USD'},
            paymentMethod: {type: 'scheme'},
            reference: '123'
        }),
        revertCheckoutState: jest.fn(),
        validateBasketPayments: jest.fn(),
        shouldCreateOrderBeforePayment: jest.fn((data) => {
            if (data?.paymentMethod?.type === 'giftcard') {
                return false
            }
            if (data?.paymentMethod?.subtype !== 'express') {
                return true
            }
            return ['applepay', 'googlepay'].includes(data?.paymentMethod?.type)
        }),
        isApplePayExpress: jest.fn(
            (data) =>
                data?.paymentMethod?.type === 'applepay' &&
                data?.paymentMethod?.subtype === 'express'
        ),
        isGooglePayExpress: jest.fn(
            (data) =>
                data?.paymentMethod?.type === 'googlepay' &&
                data?.paymentMethod?.subtype === 'express'
        ),
        isPayPalExpress: jest.fn(
            (data) =>
                data?.paymentMethod?.type === 'paypal' && data?.paymentMethod?.subtype === 'express'
        )
    }
})

jest.mock('../../helpers/orderHelper.js', () => ({
    createOrderUsingOrderNo: jest.fn(),
    failOrderAndReopenBasket: jest.fn(),
    updateOrderPaymentInstrument: jest.fn()
}))

describe('payments controller', () => {
    let req, res, next
    const mockBasket = {
        basketId: 'testBasket',
        c_orderNo: '123',
        customerInfo: {customerId: 'testCustomer'},
        billingAddress: {firstName: 'John', lastName: 'Doe'},
        shipments: [{shippingAddress: {}}],
        currency: 'USD',
        orderTotal: 1000,
        productItems: []
    }

    beforeEach(() => {
        req = {
            body: {data: {paymentMethod: {type: 'scheme'}}},
            query: {siteId: 'RefArch'},
            ip: '127.0.0.1'
        }
        res = {
            locals: {
                adyen: {
                    basket: mockBasket,
                    adyenConfig: {},
                    siteId: 'RefArch',
                    basketService: {
                        addShopperData: jest.fn(),
                        addPaymentInstrument: jest.fn(),
                        update: jest.fn()
                    }
                }
            }
        }
        next = jest.fn()

        // Reset mocks
        jest.clearAllMocks()

        // Mock AdyenClientProvider
        AdyenClientProvider.mockImplementation(() => ({
            getPaymentsApi: () => ({
                payments: mockPayments
            })
        }))

        orderHelper.createOrderUsingOrderNo.mockResolvedValue({orderNo: '123'})
    })

    it.each([
        {title: 'Invalid Payment Method Id', detail: 'CREDIT_CARD ()'},
        {basketId: 'testBasket', paymentInstruments: []}
    ])(
        'does not create an order or authorize after SFCC instrument creation fails: %j',
        async (response) => {
            createShopperBasketsClient.mockReturnValue({
                addPaymentInstrumentToBasket: jest.fn().mockResolvedValue(response)
            })
            res.locals.adyen.basketService = new BasketService(res.locals.adyen, res)

            await sendPayments(req, res, next)

            expect(orderHelper.createOrderUsingOrderNo).not.toHaveBeenCalled()
            expect(mockPayments).not.toHaveBeenCalled()
            expect(next).toHaveBeenCalledWith(expect.any(AdyenError))
            expect(paymentsHelper.revertCheckoutState).toHaveBeenCalled()
            expect(res.locals.adyen.basket).toBe(mockBasket)
        }
    )

    it('authorizes a brandless scheme only after adding an AdyenComponent instrument', async () => {
        const addInstrument = jest.fn().mockResolvedValue({
            basketId: 'testBasket',
            paymentInstruments: [
                {paymentInstrumentId: 'pi_new', paymentMethodId: 'AdyenComponent', amount: 10}
            ]
        })
        createShopperBasketsClient.mockReturnValue({addPaymentInstrumentToBasket: addInstrument})
        res.locals.adyen.basketService = new BasketService(res.locals.adyen, res)
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.AUTHORISED,
            pspReference: 'psp123'
        })

        await sendPayments(req, res, next)

        expect(addInstrument).toHaveBeenCalledWith(
            expect.objectContaining({
                body: expect.objectContaining({
                    paymentMethodId: 'AdyenComponent',
                    paymentCard: {cardType: 'scheme'},
                    c_paymentMethodType: 'scheme'
                })
            })
        )
        expect(orderHelper.createOrderUsingOrderNo).toHaveBeenCalled()
        expect(mockPayments).toHaveBeenCalled()
        expect(addInstrument.mock.invocationCallOrder[0]).toBeLessThan(
            orderHelper.createOrderUsingOrderNo.mock.invocationCallOrder[0]
        )
        expect(orderHelper.createOrderUsingOrderNo.mock.invocationCallOrder[0]).toBeLessThan(
            mockPayments.mock.invocationCallOrder[0]
        )
        expect(next).toHaveBeenCalledWith()
    })

    it('standard payment (scheme): pre-creates order and skips basket update on AUTHORISED', async () => {
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.AUTHORISED,
            merchantReference: 'ref123',
            pspReference: 'psp123'
        })

        await sendPayments(req, res, next)

        // addPaymentInstrument called before Adyen (pre-create step)
        expect(res.locals.adyen.basketService.addPaymentInstrument).toHaveBeenCalled()
        expect(warnForMissingDcapFields).toHaveBeenCalledWith(
            expect.objectContaining({
                amount: {value: 1000, currency: 'USD'},
                paymentMethod: {type: 'scheme'},
                reference: '123'
            })
        )
        expect(mockPayments).toHaveBeenCalled()
        expect(orderHelper.createOrderUsingOrderNo).toHaveBeenCalled()
        // basket was consumed by order creation — must NOT attempt basket update
        expect(res.locals.adyen.basketService.update).not.toHaveBeenCalled()
        // PSP reference patched onto the pre-created order
        expect(orderHelper.updateOrderPaymentInstrument).toHaveBeenCalledWith(
            '123',
            'RefArch',
            'psp123',
            {
                pspReference: 'psp123',
                cardInstallments: undefined,
                donationToken: undefined
            }
        )
        expect(res.locals.response).toEqual({
            isFinal: true,
            isSuccessful: true,
            merchantReference: 'ref123',
            order: undefined,
            resultCode: RESULT_CODES.AUTHORISED
        })
        expect(next).toHaveBeenCalledWith()
    })

    it('standard payment (scheme): pre-creates order and skips basket update on 3DS action', async () => {
        const mockAction = {type: 'threeDS2'}
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.CHALLENGE_SHOPPER,
            action: mockAction
        })

        await sendPayments(req, res, next)

        expect(orderHelper.createOrderUsingOrderNo).toHaveBeenCalled()
        // basket was consumed — must NOT attempt basket update
        expect(res.locals.adyen.basketService.update).not.toHaveBeenCalled()
        // no pspReference in the 3DS challenge response — no PI update
        expect(orderHelper.updateOrderPaymentInstrument).not.toHaveBeenCalled()
        expect(res.locals.response).toEqual({
            isFinal: false,
            isSuccessful: true,
            merchantReference: '123',
            action: mockAction,
            order: undefined,
            resultCode: RESULT_CODES.CHALLENGE_SHOPPER
        })
        expect(next).toHaveBeenCalledWith()
    })

    it('standard payment (scheme): persists pspReference on pre-created order on redirect (non-final)', async () => {
        const mockAction = {type: 'redirect', url: 'https://ideal.nl'}
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.REDIRECT_SHOPPER,
            action: mockAction,
            pspReference: 'psp-redirect-123'
        })

        await sendPayments(req, res, next)

        expect(orderHelper.createOrderUsingOrderNo).toHaveBeenCalled()
        expect(res.locals.adyen.basketService.update).not.toHaveBeenCalled()
        expect(orderHelper.updateOrderPaymentInstrument).toHaveBeenCalledWith(
            '123',
            'RefArch',
            'psp-redirect-123',
            {
                pspReference: 'psp-redirect-123',
                cardInstallments: undefined,
                donationToken: undefined
            }
        )
        expect(res.locals.response).toEqual({
            isFinal: false,
            isSuccessful: true,
            merchantReference: '123',
            action: mockAction,
            order: undefined,
            resultCode: RESULT_CODES.REDIRECT_SHOPPER
        })
        expect(next).toHaveBeenCalledWith()
    })

    it('standard payment (scheme): fails order and reopens basket on refused payment', async () => {
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.ERROR,
            merchantReference: 'ref123'
        })
        orderHelper.failOrderAndReopenBasket.mockResolvedValue('newBasket456')

        await sendPayments(req, res, next)

        expect(orderHelper.failOrderAndReopenBasket).toHaveBeenCalled()
        expect(paymentsHelper.revertCheckoutState).not.toHaveBeenCalled()
        const err = next.mock.calls[0][0]
        expect(err).toBeInstanceOf(AdyenError)
        expect(err.newBasketId).toBe('newBasket456')
    })

    it.each([['applepay'], ['googlepay']])(
        '%s express: pre-creates order and skips basket update on AUTHORISED',
        async (type) => {
            req.body.data = {paymentMethod: {type, subtype: 'express'}}
            res.locals.adyen.basketService.addShopperData = jest.fn()
            mockPayments.mockResolvedValue({
                resultCode: RESULT_CODES.AUTHORISED,
                merchantReference: 'ref123',
                pspReference: 'psp456'
            })

            await sendPayments(req, res, next)

            expect(res.locals.adyen.basketService.addPaymentInstrument).toHaveBeenCalled()
            expect(orderHelper.createOrderUsingOrderNo).toHaveBeenCalledTimes(1)
            // basket was consumed by order creation — must NOT attempt basket update
            expect(res.locals.adyen.basketService.update).not.toHaveBeenCalled()
            expect(orderHelper.updateOrderPaymentInstrument).toHaveBeenCalledWith(
                '123',
                'RefArch',
                'psp456',
                {
                    pspReference: 'psp456',
                    cardInstallments: undefined,
                    donationToken: undefined
                }
            )
            expect(res.locals.response.isSuccessful).toBe(true)
            expect(next).toHaveBeenCalledWith()
        }
    )

    it('googlepay express: fails order and reopens basket on refused payment', async () => {
        req.body.data = {paymentMethod: {type: 'googlepay', subtype: 'express'}}
        res.locals.adyen.basketService.addShopperData = jest.fn()
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.REFUSED,
            merchantReference: 'ref123'
        })
        orderHelper.failOrderAndReopenBasket.mockResolvedValue('newBasket456')

        await sendPayments(req, res, next)

        expect(orderHelper.failOrderAndReopenBasket).toHaveBeenCalledWith(res.locals.adyen, '123', {
            reopenBasket: true,
            removeShippingAddress: true
        })
        expect(paymentsHelper.revertCheckoutState).not.toHaveBeenCalled()
        const err = next.mock.calls[0][0]
        expect(err.newBasketId).toBe('newBasket456')
    })

    it('applepay express on a temporary basket: fails order without reopening the basket', async () => {
        req.body.data = {paymentMethod: {type: 'applepay', subtype: 'express'}}
        res.locals.adyen.basket = {...mockBasket, temporaryBasket: true}
        res.locals.adyen.basketService.addShopperData = jest.fn()
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.REFUSED,
            merchantReference: 'ref123'
        })
        orderHelper.failOrderAndReopenBasket.mockResolvedValue(null)

        await sendPayments(req, res, next)

        expect(orderHelper.failOrderAndReopenBasket).toHaveBeenCalledWith(res.locals.adyen, '123', {
            reopenBasket: false,
            removeShippingAddress: true
        })
        const err = next.mock.calls[0][0]
        expect(err.newBasketId).toBeUndefined()
    })

    it('paypal express: does not pre-create the order and updates basket with action on redirect', async () => {
        req.body.data = {paymentMethod: {type: 'paypal', subtype: 'express'}}
        res.locals.adyen.basketService.addShopperData = jest.fn()
        const mockAction = {type: 'redirect'}
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.REDIRECT_SHOPPER,
            action: mockAction
        })

        await sendPayments(req, res, next)

        expect(orderHelper.createOrderUsingOrderNo).not.toHaveBeenCalled()
        // no pre-created order — basket update should be called
        expect(res.locals.adyen.basketService.update).toHaveBeenCalled()
        expect(res.locals.response).toEqual({
            isFinal: false,
            isSuccessful: true,
            merchantReference: '123',
            action: mockAction,
            order: undefined,
            resultCode: RESULT_CODES.REDIRECT_SHOPPER
        })
        expect(next).toHaveBeenCalledWith()
    })

    it('paypal express: reverts checkout state on refused payment', async () => {
        req.body.data = {paymentMethod: {type: 'paypal', subtype: 'express'}}
        res.locals.adyen.basketService.addShopperData = jest.fn()
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.REFUSED,
            merchantReference: 'ref123'
        })

        await sendPayments(req, res, next)

        expect(orderHelper.failOrderAndReopenBasket).not.toHaveBeenCalled()
        expect(paymentsHelper.revertCheckoutState).toHaveBeenCalledWith(
            res.locals.adyen,
            'sendPayments'
        )
        expect(next).toHaveBeenCalledWith(expect.any(AdyenError))
        expect(next.mock.calls[0][0].paymentRefused).toBe(true)
    })

    it('throws when adyenContext is not set', async () => {
        res.locals.adyen = undefined
        await sendPayments(req, res, next)
        expect(next).toHaveBeenCalledWith(expect.any(AdyenError))
    })

    it('skips basket recovery when adyenContext is not set', async () => {
        res.locals.adyen = undefined

        await sendPayments(req, res, next)

        expect(orderHelper.failOrderAndReopenBasket).not.toHaveBeenCalled()
        expect(paymentsHelper.revertCheckoutState).not.toHaveBeenCalled()
        const err = next.mock.calls[0][0]
        expect(err.message).toBe(ERROR_MESSAGE.ADYEN_CONTEXT_NOT_FOUND)
        expect(err.newBasketId).toBeUndefined()
    })

    it('calls addShopperData for Apple Pay Express', async () => {
        req.body.data = {paymentMethod: {type: 'applepay', subtype: 'express'}}
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.AUTHORISED,
            merchantReference: 'ref123'
        })

        await sendPayments(req, res, next)

        expect(res.locals.adyen.basketService.addShopperData).toHaveBeenCalled()
        expect(next).toHaveBeenCalledWith()
    })

    it('calls addShopperData for Google Pay Express', async () => {
        req.body.data = {paymentMethod: {type: 'googlepay', subtype: 'express'}}
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.AUTHORISED,
            merchantReference: 'ref123'
        })

        await sendPayments(req, res, next)

        expect(res.locals.adyen.basketService.addShopperData).toHaveBeenCalled()
        expect(next).toHaveBeenCalledWith()
    })

    it('handles successful payment without pspReference', async () => {
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.AUTHORISED,
            merchantReference: 'ref123'
        })

        await sendPayments(req, res, next)

        expect(res.locals.response.isSuccessful).toBe(true)
        expect(next).toHaveBeenCalledWith()
    })

    it('saves partial gift card payment order data to basket', async () => {
        req.body.data = {paymentMethod: {type: 'giftcard'}}
        const mockOrderData = {orderData: '...'}
        mockPayments.mockResolvedValue({
            resultCode: RESULT_CODES.PRESENT_TO_SHOPPER,
            order: mockOrderData
        })

        await sendPayments(req, res, next)

        expect(res.locals.adyen.basketService.update).toHaveBeenCalledWith({
            c_orderData: JSON.stringify(mockOrderData)
        })
        expect(res.locals.response.isFinal).toBe(false)
        expect(res.locals.response.isSuccessful).toBe(true)
        expect(next).toHaveBeenCalledWith()
    })
})

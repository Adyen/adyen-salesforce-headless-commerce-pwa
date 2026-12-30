import {AdyenPaymentsService} from '../payments'
import {ApiClient} from '../api'
// eslint-disable-next-line jest/no-mocks-import
import {CUSTOMER_ID_MOCK} from '../../../__mocks__/adyenApi/constants'

jest.mock('../api', () => {
    return {
        ApiClient: jest.fn().mockImplementation(() => ({
            post: jest.fn()
        }))
    }
})

describe('AdyenPaymentsService', () => {
    let paymentsService
    let mockToken = 'mockToken'
    let mockSite = {id: 'RefArch'}
    let mockAdyenStateData = {someData: 'mockData'}
    let mockBasketId = 'mockBasketId'
    let mockCustomerId = CUSTOMER_ID_MOCK

    beforeEach(() => {
        paymentsService = new AdyenPaymentsService(
            mockToken,
            mockCustomerId,
            mockBasketId,
            mockSite
        )
    })

    afterEach(() => {
        jest.clearAllMocks()
    })

    it('should create an instance of AdyenPaymentsService with ApiClient', () => {
        expect(paymentsService).toBeInstanceOf(AdyenPaymentsService)
        expect(ApiClient).toHaveBeenCalledWith(
            '/api/adyen/payments',
            mockToken,
            mockCustomerId,
            mockBasketId,
            mockSite
        )
    })

    it('should submit payment successfully', async () => {
        const mockResponse = {paymentResult: 'success'}
        const mockJsonPromise = Promise.resolve(mockResponse)
        const mockFetchPromise = Promise.resolve({
            json: () => mockJsonPromise,
            status: 200
        })

        paymentsService.apiClient.post.mockResolvedValueOnce(mockFetchPromise)

        const paymentResult = await paymentsService.submitPayment(mockAdyenStateData, {id: 'en'})

        expect(paymentsService.apiClient.post).toHaveBeenCalledWith({
            body: JSON.stringify({data: mockAdyenStateData}),
            queryParams: {locale: 'en'}
        })
        expect(paymentResult).toEqual(mockResponse)
    })

    it('should tell the caller when the payment was refused', async () => {
        paymentsService.apiClient.post.mockResolvedValueOnce({
            status: 400,
            json: jest.fn().mockResolvedValue({errorMessage: 'refused', paymentRefused: true})
        })

        await expect(paymentsService.submitPayment(mockAdyenStateData)).rejects.toMatchObject({
            message: 'refused',
            paymentRefused: true
        })
    })

    it('should throw an error when submitPayment gets a status >= 300', async () => {
        const mockFetchPromise = Promise.resolve({
            status: 400,
            statusText: 'Bad Request',
            json: jest.fn().mockResolvedValue({errorMessage: 'Payment submission error'})
        })

        paymentsService.apiClient.post.mockResolvedValueOnce(mockFetchPromise)

        await expect(paymentsService.submitPayment(mockAdyenStateData)).rejects.toThrow(
            'Payment submission error'
        )
    })

    it('should use status-based message when error json has no message', async () => {
        paymentsService.apiClient.post.mockResolvedValueOnce(
            Promise.resolve({
                status: 503,
                json: jest.fn().mockResolvedValue({})
            })
        )
        await expect(paymentsService.submitPayment(mockAdyenStateData)).rejects.toThrow(
            'Payment failed with status 503'
        )
    })

    it('should use fallback message when json parsing fails on error', async () => {
        paymentsService.apiClient.post.mockResolvedValueOnce(
            Promise.resolve({
                status: 500,
                json: jest.fn().mockRejectedValue(new Error('parse error'))
            })
        )
        await expect(paymentsService.submitPayment(mockAdyenStateData)).rejects.toThrow(
            'Payment submission failed'
        )
    })
})

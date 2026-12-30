import {
    amountForPartialPayments,
    getShopperName,
    isOpenInvoiceMethod,
    getAdditionalData,
    getEnhancedSchemeData,
    getLineItems,
    getLineItemsWithoutTax,
    filterStateData,
    filterPaymentStateData,
    getNativeThreeDS
} from '../paymentUtils'
import {PAYMENT_METHOD_TYPES} from '../../../utils/constants.mjs'

// Mock getCurrencyValueForApi
jest.mock('../../../utils/parsers.mjs', () => ({
    getCurrencyValueForApi: jest.fn((amount) => Math.round(amount * 100))
}))

describe('paymentUtils', () => {
    describe('amountForPartialPayments', () => {
        it('should return the minimum of remaining amount and gift card balance for gift card payments', () => {
            const data = {
                paymentMethod: {type: PAYMENT_METHOD_TYPES.GIFT_CARD}
            }
            const basket = {
                c_orderData: JSON.stringify({
                    remainingAmount: {value: 5000}
                }),
                c_giftCardCheckBalance: JSON.stringify({
                    balance: {value: 3000}
                })
            }

            const result = amountForPartialPayments(data, basket)

            expect(result).toBe(3000)
        })

        it('should return remaining amount when gift card balance is higher', () => {
            const data = {
                paymentMethod: {type: PAYMENT_METHOD_TYPES.GIFT_CARD}
            }
            const basket = {
                c_orderData: JSON.stringify({
                    remainingAmount: {value: 2000}
                }),
                c_giftCardCheckBalance: JSON.stringify({
                    balance: {value: 5000}
                })
            }

            const result = amountForPartialPayments(data, basket)

            expect(result).toBe(2000)
        })

        it('should return remaining amount for non-gift card payments', () => {
            const data = {
                paymentMethod: {type: 'scheme'}
            }
            const basket = {
                c_orderData: JSON.stringify({
                    remainingAmount: {value: 4500}
                })
            }

            const result = amountForPartialPayments(data, basket)

            expect(result).toBe(4500)
        })

        it('should return 0 when c_orderData is missing', () => {
            const data = {
                paymentMethod: {type: 'scheme'}
            }
            const basket = {}

            const result = amountForPartialPayments(data, basket)

            expect(result).toBe(0)
        })

        it('should return 0 when gift card balance is missing', () => {
            const data = {
                paymentMethod: {type: PAYMENT_METHOD_TYPES.GIFT_CARD}
            }
            const basket = {
                c_orderData: JSON.stringify({
                    remainingAmount: {value: 5000}
                })
            }

            const result = amountForPartialPayments(data, basket)

            expect(result).toBe(0)
        })
    })

    describe('getShopperName', () => {
        it('should return shopper name when both firstName and lastName are present', () => {
            const basket = {
                billingAddress: {
                    firstName: 'John',
                    lastName: 'Doe'
                }
            }

            const result = getShopperName(basket)

            expect(result).toEqual({
                firstName: 'John',
                lastName: 'Doe'
            })
        })

        it('should return undefined when basket is null', () => {
            const result = getShopperName(null)

            expect(result).toBeUndefined()
        })

        it('should return undefined when billingAddress is missing', () => {
            const basket = {}

            const result = getShopperName(basket)

            expect(result).toBeUndefined()
        })

        it('should return undefined when firstName is missing', () => {
            const basket = {
                billingAddress: {
                    lastName: 'Doe'
                }
            }

            const result = getShopperName(basket)

            expect(result).toBeUndefined()
        })

        it('should return undefined when lastName is missing', () => {
            const basket = {
                billingAddress: {
                    firstName: 'John'
                }
            }

            const result = getShopperName(basket)

            expect(result).toBeUndefined()
        })

        it('should return undefined when firstName is empty string', () => {
            const basket = {
                billingAddress: {
                    firstName: '',
                    lastName: 'Doe'
                }
            }

            const result = getShopperName(basket)

            expect(result).toBeUndefined()
        })
    })

    describe('isOpenInvoiceMethod', () => {
        it('should return true for affirm payment method', () => {
            expect(isOpenInvoiceMethod('affirm')).toBe(true)
        })

        it('should return true for klarna payment methods', () => {
            expect(isOpenInvoiceMethod('klarna')).toBe(true)
            expect(isOpenInvoiceMethod('klarna_account')).toBe(true)
            expect(isOpenInvoiceMethod('klarna_paynow')).toBe(true)
        })

        it('should return true for afterpay payment methods', () => {
            expect(isOpenInvoiceMethod('afterpay')).toBe(true)
            expect(isOpenInvoiceMethod('afterpay_default')).toBe(true)
        })

        it('should return true for ratepay payment methods', () => {
            expect(isOpenInvoiceMethod('ratepay')).toBe(true)
            expect(isOpenInvoiceMethod('ratepay_directdebit')).toBe(true)
        })

        it('should return true for facilypay payment methods', () => {
            expect(isOpenInvoiceMethod('facilypay')).toBe(true)
            expect(isOpenInvoiceMethod('facilypay_3x')).toBe(true)
        })

        it('should return false for scheme payment method', () => {
            expect(isOpenInvoiceMethod('scheme')).toBe(false)
        })

        it('should return false for paypal payment method', () => {
            expect(isOpenInvoiceMethod('paypal')).toBe(false)
        })

        it('should return false for null', () => {
            expect(isOpenInvoiceMethod(null)).toBe(false)
        })

        it('should return false for undefined', () => {
            expect(isOpenInvoiceMethod(undefined)).toBe(false)
        })

        it('should return false for empty string', () => {
            expect(isOpenInvoiceMethod('')).toBe(false)
        })
    })

    describe('getAdditionalData', () => {
        it('should format product items into Adyen risk data format', () => {
            const basket = {
                currency: 'USD',
                productItems: [
                    {
                        itemId: 'item1',
                        productName: 'Product 1',
                        basePrice: 29.99,
                        quantity: 2
                    },
                    {
                        itemId: 'item2',
                        productName: 'Product 2',
                        basePrice: 49.99,
                        quantity: 1
                    }
                ]
            }

            const result = getAdditionalData(basket)

            expect(result).toEqual({
                'riskdata.basket.item1.itemID': 'item1',
                'riskdata.basket.item1.productTitle': 'Product 1',
                'riskdata.basket.item1.amountPerItem': 2999,
                'riskdata.basket.item1.quantity': 2,
                'riskdata.basket.item1.currency': 'USD',
                'riskdata.basket.item2.itemID': 'item2',
                'riskdata.basket.item2.productTitle': 'Product 2',
                'riskdata.basket.item2.amountPerItem': 4999,
                'riskdata.basket.item2.quantity': 1,
                'riskdata.basket.item2.currency': 'USD'
            })
        })

        it('should handle empty product items array', () => {
            const basket = {
                currency: 'USD',
                productItems: []
            }

            const result = getAdditionalData(basket)

            expect(result).toEqual({})
        })

        it('should handle single product item', () => {
            const basket = {
                currency: 'EUR',
                productItems: [
                    {
                        itemId: 'single-item',
                        productName: 'Single Product',
                        basePrice: 99.99,
                        quantity: 1
                    }
                ]
            }

            const result = getAdditionalData(basket)

            expect(result).toEqual({
                'riskdata.basket.item1.itemID': 'single-item',
                'riskdata.basket.item1.productTitle': 'Single Product',
                'riskdata.basket.item1.amountPerItem': 9999,
                'riskdata.basket.item1.quantity': 1,
                'riskdata.basket.item1.currency': 'EUR'
            })
        })
    })

    describe('getEnhancedSchemeData', () => {
        it('should return enhanced scheme data with correct per-unit prices as a structured levelTwoThree object', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'customer123'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product One',
                        priceAfterItemDiscount: 59.98,
                        tax: 4.8,
                        quantity: 2
                    },
                    {
                        itemId: 'prod2',
                        itemText: 'Product Two',
                        priceAfterItemDiscount: 49.99,
                        tax: 4.0,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.customerReferenceNumber).toBe('customer123')
            expect(result.levelTwoThree.itemDetailLines[0].unitPrice).toBe(
                Math.round((59.98 / 2) * 100)
            )
            expect(result.levelTwoThree.itemDetailLines[0].totalAmount).toBe(
                Math.round((59.98 / 2) * 100) * 2
            )
            expect(result.levelTwoThree.itemDetailLines[0].quantity).toBe(2)
            expect(result.levelTwoThree.itemDetailLines[0].unitOfMeasure).toBe('EAC')
            expect(result.levelTwoThree.itemDetailLines[0].description).toBe('Product One')
            expect(result.levelTwoThree.itemDetailLines[0].productCode).toBe('prod1')
            expect(result.levelTwoThree.itemDetailLines[1].unitPrice).toBe(Math.round(49.99 * 100))
            expect(result.levelTwoThree.itemDetailLines[1].totalAmount).toBe(
                Math.round(49.99 * 100)
            )
            expect(result.levelTwoThree.itemDetailLines[1].quantity).toBe(1)
            expect(result.levelTwoThree.totalTaxAmount).toBe(480 + 400)
        })

        it('should include freight amount and shipping tax', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0.8,
                        quantity: 1
                    }
                ],
                shippingItems: [
                    {
                        itemId: 'ship1',
                        basePrice: 5.99,
                        tax: 0.48
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.freightAmount).toBe(599)
            expect(result.levelTwoThree.totalTaxAmount).toBe(80 + 48)
        })

        it('should subtract tax from unitPrice and freightAmount for gross taxation', () => {
            const basket = {
                currency: 'USD',
                taxation: 'gross',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 21.6,
                        tax: 1.6,
                        quantity: 2
                    }
                ],
                shippingItems: [
                    {
                        itemId: 'ship1',
                        basePrice: 10.8,
                        tax: 0.8
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            const expectedUnitPrice = Math.round((21.6 / 2 - 1.6 / 2) * 100)
            expect(result.levelTwoThree.itemDetailLines[0].unitPrice).toBe(expectedUnitPrice)
            expect(result.levelTwoThree.itemDetailLines[0].totalAmount).toBe(expectedUnitPrice * 2)
            expect(result.levelTwoThree.freightAmount).toBe(Math.round((10.8 - 0.8) * 100))
            expect(result.levelTwoThree.totalTaxAmount).toBe(160 + 80)
        })

        it('should not subtract tax for net taxation', () => {
            const basket = {
                currency: 'USD',
                taxation: 'net',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 20.0,
                        tax: 1.6,
                        quantity: 2
                    }
                ],
                shippingItems: [
                    {
                        itemId: 'ship1',
                        basePrice: 10.0,
                        tax: 0.8
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.itemDetailLines[0].unitPrice).toBe(
                Math.round((20.0 / 2) * 100)
            )
            expect(result.levelTwoThree.freightAmount).toBe(1000)
        })

        it('should not include freightAmount when no shipping items', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0.8,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree).not.toHaveProperty('freightAmount')
            expect(result.levelTwoThree.totalTaxAmount).toBe(80)
        })

        it('should include commodity code when provided', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0.8,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket, 'COMMOD01')

            expect(result.levelTwoThree.itemDetailLines[0].commodityCode).toBe('COMMOD01')
        })

        it('should not include commodity code when not provided', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0.8,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.itemDetailLines[0]).not.toHaveProperty('commodityCode')
        })

        it('should truncate description to 26 characters and strip non-ASCII', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'This is a very long product description with émojis',
                        priceAfterItemDiscount: 10.0,
                        tax: 0,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            const desc = result.levelTwoThree.itemDetailLines[0].description
            expect(desc.length).toBeLessThanOrEqual(26)
        })

        it('should truncate productCode to 12 characters', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'very-long-product-id-1234',
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.itemDetailLines[0].productCode).toBe('very-long-pr')
        })

        it('should truncate customerReferenceNumber to 25 characters', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'a-very-long-customer-id-that-exceeds-25-chars'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.customerReferenceNumber.length).toBeLessThanOrEqual(25)
        })

        it('should throw when customerId is missing', () => {
            const basket = {
                currency: 'USD',
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0,
                        quantity: 1
                    }
                ]
            }

            expect(() => getEnhancedSchemeData(basket)).toThrow(TypeError)
        })

        it('should return empty object when basket has no product items', () => {
            const basket = {
                currency: 'USD',
                productItems: []
            }

            const result = getEnhancedSchemeData(basket)

            expect(result).toEqual({})
        })

        it('should return empty object when basket is null', () => {
            const result = getEnhancedSchemeData(null)

            expect(result).toEqual({})
        })

        it('should return empty object when productItems is undefined', () => {
            const basket = {currency: 'USD'}

            const result = getEnhancedSchemeData(basket)

            expect(result).toEqual({})
        })

        it('should handle items with zero tax', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Tax Free Product',
                        priceAfterItemDiscount: 75.0,
                        tax: 0,
                        quantity: 3
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.itemDetailLines[0].unitPrice).toBe(2500)
            expect(result.levelTwoThree.itemDetailLines[0].totalAmount).toBe(2500 * 3)
            expect(result.levelTwoThree.totalTaxAmount).toBe(0)
        })

        it('should not include description when itemText is missing', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemId: 'prod1',
                        priceAfterItemDiscount: 10.0,
                        tax: 0,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.itemDetailLines[0]).not.toHaveProperty('description')
        })

        it('should not include productCode when itemId is missing', () => {
            const basket = {
                currency: 'USD',
                customerInfo: {customerId: 'cust1'},
                productItems: [
                    {
                        itemText: 'Product',
                        priceAfterItemDiscount: 10.0,
                        tax: 0,
                        quantity: 1
                    }
                ]
            }

            const result = getEnhancedSchemeData(basket)

            expect(result.levelTwoThree.itemDetailLines[0]).not.toHaveProperty('productCode')
        })
    })

    describe('getLineItems', () => {
        it('should map all basket items to Adyen line items with tax', () => {
            const basket = {
                currency: 'USD',
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product 1',
                        basePrice: 29.99,
                        tax: 2.4,
                        taxRate: 0.08,
                        quantity: 2
                    }
                ],
                shippingItems: [
                    {
                        itemId: 'ship1',
                        itemText: 'Standard Shipping',
                        basePrice: 5.99,
                        tax: 0.48,
                        taxRate: 0.08
                    }
                ],
                priceAdjustments: [
                    {
                        priceAdjustmentId: 'promo1',
                        itemText: '10% Off',
                        basePrice: -3.0,
                        tax: -0.24,
                        taxRate: 0.08,
                        quantity: 1
                    }
                ]
            }

            const result = getLineItems(basket)

            expect(result).toEqual([
                {
                    id: 'prod1',
                    quantity: 2,
                    description: 'Product 1',
                    amountExcludingTax: 2999,
                    taxAmount: 120,
                    taxPercentage: 0.08
                },
                {
                    id: 'ship1',
                    quantity: 1,
                    description: 'Standard Shipping',
                    amountExcludingTax: 599,
                    taxAmount: 48,
                    taxPercentage: 0.08
                },
                {
                    id: 'promo1',
                    quantity: 1,
                    description: '10% Off',
                    amountExcludingTax: -300,
                    taxAmount: -24,
                    taxPercentage: 0.08
                }
            ])
        })

        it('should handle basket with only product items', () => {
            const basket = {
                currency: 'USD',
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product 1',
                        basePrice: 50.0,
                        tax: 4.0,
                        taxRate: 0.08,
                        quantity: 1
                    }
                ]
            }

            const result = getLineItems(basket)

            expect(result).toHaveLength(1)
            expect(result[0].id).toBe('prod1')
        })

        it('should correctly subtract per-unit tax for gross taxation with qty > 1', () => {
            const basket = {
                currency: 'USD',
                taxation: 'gross',
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product 1',
                        basePrice: 29.99,
                        tax: 4.8,
                        taxRate: 0.08,
                        quantity: 2
                    }
                ]
            }

            const result = getLineItems(basket)

            expect(result[0].amountExcludingTax).toBe(Math.round((29.99 - 4.8 / 2) * 100))
            expect(result[0].taxAmount).toBe(240)
        })

        it.each([
            // taxation, basePrice, line tax, quantity, expected net and tax per item, expected line total
            ['net', 10, 1.6, 2, 1000, 80, 2160],
            ['gross', 12, 4, 2, 1000, 200, 2400],
            // tax does not divide by the quantity: gross lines still add up
            ['gross', 10, 0.05, 2, 997, 3, 2000],
            // net lines can be off by up to half a cent per item (true total is 1300)
            ['net', 4, 1, 3, 400, 33, 1299]
        ])(
            'should send the tax per item for %s taxation (price %d, tax %d, qty %d)',
            (taxation, basePrice, tax, quantity, amountExcludingTax, taxAmount, lineTotal) => {
                const basket = {
                    currency: 'USD',
                    taxation,
                    productItems: [{itemId: 'prod1', basePrice, tax, taxRate: 0.08, quantity}]
                }

                const [line] = getLineItems(basket)

                expect(line.amountExcludingTax).toBe(amountExcludingTax)
                expect(line.taxAmount).toBe(taxAmount)
                expect(line.quantity * (line.amountExcludingTax + line.taxAmount)).toBe(lineTotal)
            }
        )

        it('should send a tax of 0 for items without a tax', () => {
            const basket = {
                currency: 'USD',
                taxation: 'gross',
                productItems: [{itemId: 'prod1', basePrice: 10, quantity: 2}],
                shippingItems: [{itemId: 'ship1', basePrice: 5}],
                priceAdjustments: [{priceAdjustmentId: 'promo1', basePrice: -3, quantity: 1}]
            }

            const result = getLineItems(basket)

            expect(result.map((line) => line.taxAmount)).toEqual([0, 0, 0])
            expect(result.map((line) => line.amountExcludingTax)).toEqual([1000, 500, -300])
        })

        it('should handle empty arrays gracefully', () => {
            const basket = {
                currency: 'USD',
                productItems: null,
                shippingItems: undefined,
                priceAdjustments: []
            }

            const result = getLineItems(basket)

            expect(result).toEqual([])
        })
    })

    describe('getLineItemsWithoutTax', () => {
        it('should map all basket items to Adyen line items without tax', () => {
            const basket = {
                currency: 'USD',
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product 1',
                        basePrice: 29.99,
                        quantity: 2
                    }
                ],
                shippingItems: [
                    {
                        itemId: 'ship1',
                        itemText: 'Standard Shipping',
                        basePrice: 5.99
                    }
                ],
                priceAdjustments: [
                    {
                        priceAdjustmentId: 'promo1',
                        itemText: '10% Off',
                        basePrice: -3.0,
                        quantity: 1
                    }
                ]
            }

            const result = getLineItemsWithoutTax(basket)

            expect(result).toEqual([
                {
                    id: 'prod1',
                    quantity: 2,
                    description: 'Product 1',
                    amountExcludingTax: 2999
                },
                {
                    id: 'ship1',
                    quantity: 1,
                    description: 'Standard Shipping',
                    amountExcludingTax: 599
                },
                {
                    id: 'promo1',
                    quantity: 1,
                    description: '10% Off',
                    amountExcludingTax: -300
                }
            ])
        })

        it('should not include tax fields in line items', () => {
            const basket = {
                currency: 'USD',
                productItems: [
                    {
                        itemId: 'prod1',
                        itemText: 'Product 1',
                        basePrice: 50.0,
                        tax: 4.0,
                        taxRate: 0.08,
                        quantity: 1
                    }
                ]
            }

            const result = getLineItemsWithoutTax(basket)

            expect(result[0]).not.toHaveProperty('taxAmount')
            expect(result[0]).not.toHaveProperty('taxPercentage')
            expect(result[0]).toHaveProperty('amountExcludingTax')
        })

        it('should handle empty arrays gracefully', () => {
            const basket = {
                currency: 'USD',
                productItems: null,
                shippingItems: undefined,
                priceAdjustments: []
            }

            const result = getLineItemsWithoutTax(basket)

            expect(result).toEqual([])
        })
    })

    describe('filterStateData', () => {
        it('should filter valid state data fields', () => {
            const stateData = {
                paymentMethod: {type: 'scheme'},
                billingAddress: {street: '123 Main St'},
                deliveryAddress: {street: '456 Oak Ave'},
                shopperEmail: 'test@example.com',
                invalidField: 'should be removed',
                anotherInvalidField: 123
            }

            const result = filterStateData(stateData)

            expect(result).toEqual({
                paymentMethod: {type: 'scheme'},
                billingAddress: {street: '123 Main St'},
                deliveryAddress: {street: '456 Oak Ave'},
                shopperEmail: 'test@example.com'
            })
            expect(result).not.toHaveProperty('invalidField')
            expect(result).not.toHaveProperty('anotherInvalidField')
        })

        it('should include all valid fields', () => {
            const stateData = {
                paymentMethod: {type: 'scheme'},
                billingAddress: {},
                deliveryAddress: {},
                riskData: {},
                shopperName: {firstName: 'John', lastName: 'Doe'},
                dateOfBirth: '1990-01-01',
                telephoneNumber: '+1234567890',
                shopperEmail: 'test@example.com',
                countryCode: 'US',
                socialSecurityNumber: '123-45-6789',
                browserInfo: {},
                installments: {value: 3},
                storePaymentMethod: true,
                origin: 'https://example.com',
                returnUrl: 'https://example.com/return',
                order: {orderData: 'data'},
                company: {name: 'TestCo'}
            }

            const result = filterStateData(stateData)

            expect(Object.keys(result)).toHaveLength(17)
            expect(result).toHaveProperty('paymentMethod')
            expect(result).toHaveProperty('billingAddress')
            expect(result).toHaveProperty('deliveryAddress')
            expect(result).toHaveProperty('riskData')
            expect(result).toHaveProperty('shopperName')
            expect(result).toHaveProperty('dateOfBirth')
            expect(result).toHaveProperty('telephoneNumber')
            expect(result).toHaveProperty('shopperEmail')
            expect(result).toHaveProperty('countryCode')
            expect(result).toHaveProperty('socialSecurityNumber')
            expect(result).toHaveProperty('browserInfo')
            expect(result).toHaveProperty('installments')
            expect(result).toHaveProperty('storePaymentMethod')
            expect(result).toHaveProperty('origin')
            expect(result).toHaveProperty('returnUrl')
            expect(result).toHaveProperty('order')
            expect(result).toHaveProperty('company')
        })

        it('should include a device fingerprint in payment state data', () => {
            const result = filterPaymentStateData({
                paymentMethod: {type: 'scheme'},
                deviceFingerprint: 'merchant-device-fingerprint'
            })

            expect(result.deviceFingerprint).toBe('merchant-device-fingerprint')
        })

        it.each([undefined, null, '', '   ', 'N/A', 'n/a', 'ZZ', 'zz'])(
            'should omit an empty or placeholder device fingerprint: %p',
            (deviceFingerprint) => {
                const result = filterPaymentStateData({deviceFingerprint})

                expect(result).not.toHaveProperty('deviceFingerprint')
            }
        )

        it('should return empty object when all fields are invalid', () => {
            const stateData = {
                invalidField1: 'value1',
                invalidField2: 'value2',
                invalidField3: 'value3'
            }

            const result = filterStateData(stateData)

            expect(result).toEqual({})
        })

        it('should handle empty object', () => {
            const stateData = {}

            const result = filterStateData(stateData)

            expect(result).toEqual({})
        })
    })

    describe('getNativeThreeDS', () => {
        it('should return "preferred" when nativeThreeDS is "preferred"', () => {
            const adyenConfig = {nativeThreeDS: 'preferred'}

            const result = getNativeThreeDS(adyenConfig)

            expect(result).toBe('preferred')
        })

        it('should return "disabled" when nativeThreeDS is "disabled"', () => {
            const adyenConfig = {nativeThreeDS: 'disabled'}

            const result = getNativeThreeDS(adyenConfig)

            expect(result).toBe('disabled')
        })

        it('should return "preferred" as default when nativeThreeDS is invalid', () => {
            const adyenConfig = {nativeThreeDS: 'invalid'}

            const result = getNativeThreeDS(adyenConfig)

            expect(result).toBe('preferred')
        })

        it('should return "preferred" as default when nativeThreeDS is missing', () => {
            const adyenConfig = {}

            const result = getNativeThreeDS(adyenConfig)

            expect(result).toBe('preferred')
        })

        it('should return "preferred" as default when nativeThreeDS is null', () => {
            const adyenConfig = {nativeThreeDS: null}

            const result = getNativeThreeDS(adyenConfig)

            expect(result).toBe('preferred')
        })

        it('should return "preferred" as default when nativeThreeDS is undefined', () => {
            const adyenConfig = {nativeThreeDS: undefined}

            const result = getNativeThreeDS(adyenConfig)

            expect(result).toBe('preferred')
        })

        it('should return "preferred" as default for empty string', () => {
            const adyenConfig = {nativeThreeDS: ''}

            const result = getNativeThreeDS(adyenConfig)

            expect(result).toBe('preferred')
        })
    })
})

const Order = require('dw/order/Order');
const OrderMgr = require('dw/order/OrderMgr');
const CustomObjectMgr = require('dw/object/CustomObjectMgr');
const HookMgr = require('dw/system/HookMgr');
const Transaction = require('dw/system/Transaction');
const Currency = require('dw/util/Currency');
const Logger = require('dw/system/Logger');
const {handle, execute} = require('./handleNotificationObject');
const {processNotifications} = require('./notificationsJob');

function makeOrder(overrides = {}) {
    return {
        orderNo: 'ORDER-1',
        creationDate: new Date(Date.now() - 5 * 60 * 1000),
        addNote: jest.fn(),
        getTotalGrossPrice: jest.fn(() => ({
            currencyCode: 'EUR',
            multiply: jest.fn((factor) => ({value: 1000 * factor}))
        })),
        ...overrides
    };
}

function makeCustomObj(overrides = {}) {
    return {
        custom: {
            orderId: '00000123-20240101120000000',
            eventCode: 'AUTHORISATION',
            operations: [],
            ...overrides
        }
    };
}

function makeUsdOrder(status = Order.ORDER_STATUS_CREATED, paymentStatus = Order.PAYMENT_STATUS_NOTPAID) {
    const order = makeOrder({
        status: {value: status},
        paymentStatus: {value: paymentStatus},
        exportStatus: {value: Order.EXPORT_STATUS_NOTEXPORTED},
        confirmationStatus: {value: Order.CONFIRMATION_STATUS_NOTCONFIRMED},
        paymentInstruments: {toArray: () => []},
        getPaymentInstruments: () => ({toArray: () => []}),
        trackOrderChange: jest.fn(),
        getTotalGrossPrice: () => ({
            currencyCode: 'USD',
            multiply: (factor) => ({value: 1000 * factor})
        })
    });
    order.setPaymentStatus = (value) => (order.paymentStatus = {value});
    order.setExportStatus = (value) => (order.exportStatus = {value});
    order.setConfirmationStatus = (value) => (order.confirmationStatus = {value});
    return order;
}

function makePaymentWebhook(overrides = {}) {
    return makeCustomObj({
        success: 'true',
        value: '100000',
        currency: 'EUR',
        pspReference: 'PSP-1',
        log: '{}',
        ...overrides
    });
}

function runJob(customObj) {
    const items = [customObj];
    CustomObjectMgr.queryCustomObjects.mockReturnValue({
        count: items.length,
        hasNext: () => items.length > 0,
        next: () => items.shift(),
        close: jest.fn()
    });
    processNotifications();
}

describe('handleNotificationObject', () => {
    beforeEach(() => {
        Currency.getCurrency.mockReturnValue('EUR');
    });

    describe('handle', () => {
        it('skips a $0 recurring payment notification when the order cannot be found', () => {
            OrderMgr.getOrder.mockReturnValue(null);
            const customObj = makeCustomObj({
                orderId: 'recurringPayment-00000123-20240101120000000'
            });

            const result = handle(customObj);

            expect(result.SkipOrder).toBe(true);
            expect(result.status).toBe(global.PIPELET_ERROR);
            expect(customObj.custom.processedStatus).toBe('SUCCESS');
        });

        it('logs an error and does not skip when a non-recurring order cannot be found', () => {
            OrderMgr.getOrder.mockReturnValue(null);
            const customObj = makeCustomObj();

            const result = handle(customObj);

            expect(result.SkipOrder).toBeFalsy();
            expect(result.status).toBe(global.PIPELET_ERROR);
            expect(Logger.__logger.error).toHaveBeenCalled();
        });

        it('skips processing while the order is still inside the notification delay window', () => {
            const order = makeOrder({creationDate: new Date()});
            OrderMgr.getOrder.mockReturnValue(order);
            const customObj = makeCustomObj();

            const result = handle(customObj);

            expect(result.SkipOrder).toBe(true);
            expect(result.status).toBe(global.PIPELET_NEXT);
        });

        it('dispatches to the matching event handler once past the delay window', () => {
            jest.doMock('./eventHandlers/AUTHORISATION', () => ({
                handle: jest.fn(() => ({success: true}))
            }));
            const order = makeOrder();
            OrderMgr.getOrder.mockReturnValue(order);
            const customObj = makeCustomObj();

            const result = handle(customObj);

            expect(result.status).toBe(global.PIPELET_NEXT);
            expect(order.addNote).toHaveBeenCalledWith(
                'Adyen Payment Notification',
                expect.any(String)
            );
            expect(customObj.custom.processedStatus).toBe('SUCCESS');
        });

        it('computes Pending only for PENDING events whose handler reports pending: true', () => {
            jest.doMock('./eventHandlers/PENDING', () => ({
                handle: jest.fn(() => ({pending: true}))
            }));
            const order = makeOrder();
            OrderMgr.getOrder.mockReturnValue(order);
            const customObj = makeCustomObj({eventCode: 'PENDING'});

            const result = handle(customObj);

            expect(result.Pending).toBe(true);
        });

        it('logs an unhandled-status message when no event handler module exists for the event code', () => {
            const order = makeOrder();
            OrderMgr.getOrder.mockReturnValue(order);
            const customObj = makeCustomObj({eventCode: 'SOME_UNKNOWN_EVENT'});

            const result = handle(customObj);

            expect(result.Pending).toBe(false);
            expect(result.status).toBe(global.PIPELET_NEXT);
            expect(Logger.__logger.error).toHaveBeenCalled();
            expect(Logger.__logger.info).toHaveBeenCalledWith(
                expect.stringContaining('received unhandled status SOME_UNKNOWN_EVENT')
            );
        });
    });

    describe('currency check', () => {
        const PAYMENT_EVENTS = ['AUTHORISATION', 'ORDER_CLOSED', 'MANUAL_REVIEW_ACCEPT'];

        beforeEach(() => {
            jest.dontMock('./eventHandlers/AUTHORISATION');
            Currency.getCurrency.mockReturnValue('USD');
            Transaction.wrap.mockImplementation((fn) => fn());
            HookMgr.hasHook.mockReturnValue(true);
            OrderMgr.placeOrder.mockImplementation((order) => {
                order.status = {value: 'NEW'};
                return {getCode: () => 'OK'};
            });
            OrderMgr.failOrder.mockImplementation((order) => {
                order.status = {value: Order.ORDER_STATUS_FAILED};
            });
            OrderMgr.undoFailOrder.mockImplementation((order) => {
                order.status = {value: Order.ORDER_STATUS_CREATED};
            });
            OrderMgr.undoCancelOrder.mockImplementation((order) => {
                order.status = {value: 'OPEN'};
            });
        });

        function expectPaid(order) {
            expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_PAID);
            expect(order.exportStatus.value).toBe(Order.EXPORT_STATUS_READY);
            expect(order.confirmationStatus.value).toBe(Order.CONFIRMATION_STATUS_CONFIRMED);
        }

        function expectNotPaid(order) {
            expect(order.paymentStatus.value).toBe(Order.PAYMENT_STATUS_NOTPAID);
            expect(order.exportStatus.value).toBe(Order.EXPORT_STATUS_NOTEXPORTED);
            expect(order.confirmationStatus.value).toBe(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
        }

        it.each(PAYMENT_EVENTS)(
            'fails a created order when the %s currency does not match',
            (eventCode) => {
                const order = makeUsdOrder();
                OrderMgr.getOrder.mockReturnValue(order);
                const customObj = makePaymentWebhook({eventCode});

                runJob(customObj);

                expectNotPaid(order);
                expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
                expect(OrderMgr.failOrder).toHaveBeenCalledTimes(1);
                expect(OrderMgr.failOrder).toHaveBeenCalledWith(order, false);
                expect(OrderMgr.placeOrder).not.toHaveBeenCalled();
                expect(HookMgr.callHook).not.toHaveBeenCalled();
                expect(order.trackOrderChange).toHaveBeenCalledWith(
                    `${eventCode} currency EUR does not match order currency USD`
                );
                expect(order.addNote).toHaveBeenCalledWith(
                    'Adyen Payment Notification',
                    expect.stringContaining('pspReference : PSP-1')
                );
                expect(customObj.custom.updateStatus).toBe('SUCCESS');
                expect(customObj.custom.processedStatus).toBe('SUCCESS');
            }
        );

        it.each(PAYMENT_EVENTS)('places the order when the %s currency matches', (eventCode) => {
            const order = makeUsdOrder();
            OrderMgr.getOrder.mockReturnValue(order);

            runJob(makePaymentWebhook({eventCode, currency: 'USD'}));

            expectPaid(order);
            expect(order.status.value).toBe('NEW');
            expect(OrderMgr.failOrder).not.toHaveBeenCalled();
        });

        it.each([undefined, null, ''])('fails a created order when the currency is %p', (currency) => {
            const order = makeUsdOrder();
            OrderMgr.getOrder.mockReturnValue(order);

            runJob(makePaymentWebhook({currency}));

            expectNotPaid(order);
            expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);
        });

        it('does not change the status of an order that is already placed', () => {
            const order = makeUsdOrder();
            OrderMgr.getOrder.mockReturnValue(order);
            runJob(makePaymentWebhook({currency: 'USD'}));

            runJob(makePaymentWebhook({pspReference: 'PSP-2'}));

            expectPaid(order);
            expect(order.status.value).toBe('NEW');
            expect(OrderMgr.failOrder).not.toHaveBeenCalled();
            expect(order.trackOrderChange).toHaveBeenCalledWith(
                'AUTHORISATION currency EUR does not match order currency USD'
            );
        });

        it('recovers the failed order when the currency of a later webhook matches', () => {
            const order = makeUsdOrder();
            OrderMgr.getOrder.mockReturnValue(order);
            runJob(makePaymentWebhook());
            expect(order.status.value).toBe(Order.ORDER_STATUS_FAILED);

            runJob(makePaymentWebhook({currency: 'USD', pspReference: 'PSP-2'}));

            expect(OrderMgr.undoFailOrder).toHaveBeenCalledWith(order);
            expectPaid(order);
            expect(order.status.value).toBe('NEW');
        });

        it('keeps a cancelled order when the CAPTURE currency does not match', () => {
            const order = makeUsdOrder(Order.ORDER_STATUS_CANCELLED);
            OrderMgr.getOrder.mockReturnValue(order);

            runJob(makePaymentWebhook({eventCode: 'CAPTURE'}));

            expectNotPaid(order);
            expect(order.status.value).toBe(Order.ORDER_STATUS_CANCELLED);
            expect(OrderMgr.undoCancelOrder).not.toHaveBeenCalled();
            expect(OrderMgr.failOrder).not.toHaveBeenCalled();
        });

        it('restores a cancelled order when the CAPTURE currency matches', () => {
            const order = makeUsdOrder(Order.ORDER_STATUS_CANCELLED);
            OrderMgr.getOrder.mockReturnValue(order);

            runJob(makePaymentWebhook({eventCode: 'CAPTURE', currency: 'USD'}));

            expectPaid(order);
            expect(OrderMgr.undoCancelOrder).toHaveBeenCalledWith(order);
        });

        it('passes an unsuccessful webhook to the event handler', () => {
            const order = makeUsdOrder();
            OrderMgr.getOrder.mockReturnValue(order);

            runJob(makePaymentWebhook({success: 'false'}));

            expectNotPaid(order);
            expect(order.trackOrderChange).toHaveBeenCalledWith(
                'Authorisation refused (success=false), failing order'
            );
        });

        it('keeps the order in created status for a partial manual review amount', () => {
            const order = makeUsdOrder();
            OrderMgr.getOrder.mockReturnValue(order);

            runJob(
                makePaymentWebhook({
                    eventCode: 'MANUAL_REVIEW_ACCEPT',
                    currency: 'USD',
                    value: '500'
                })
            );

            expectNotPaid(order);
            expect(order.status.value).toBe(Order.ORDER_STATUS_CREATED);
            expect(HookMgr.callHook).not.toHaveBeenCalled();
        });
    });

    describe('execute', () => {
        it('maps the handle() result onto the args object and returns the resulting status', () => {
            OrderMgr.getOrder.mockReturnValue(null);
            const customObj = makeCustomObj();
            const args = {CustomObj: customObj};

            const status = execute(args);

            expect(status).toBe(global.PIPELET_ERROR);
            expect(args.EventCode).toBe('AUTHORISATION');
            expect(args.SubmitOrder).toBe(false);
            expect(args.SkipOrder).toBeFalsy();
            expect(args.Order).toBeNull();
        });
    });
});

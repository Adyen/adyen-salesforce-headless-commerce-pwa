const Order = require('dw/order/Order');
const OrderMgr = require('dw/order/OrderMgr');
const PaymentTransaction = require('dw/order/PaymentTransaction');
const Transaction = require('dw/system/Transaction');
const AdyenLogs = require('*/cartridge/scripts/logs/adyenCustomLogs');
const {placeOrder} = require('*/cartridge/scripts/utils/orderHelper');
const {isWebhookSuccessful, updatePaymentTransaction} = require('*/cartridge/scripts/utils/notificationEventHelper');
const constants = require('*/cartridge/scripts/utils/constants');

/**
 * Handles duplicate callback when order is already paid
 * @param {dw.order.Order} order - The order object
 */
function handleDuplicateCallback(order) {
    AdyenLogs.info_log(`Duplicate callback received for order ${order.orderNo}.`);
}

/**
 * Handles partial payment scenario
 * @param {dw.order.Order} order - The order object
 * @param {Object} customObj - Custom object from webhook
 * @param {number} totalAmount - Total order amount
 */
function handlePartialPayment(order, customObj, totalAmount) {
    order.setPaymentStatus(Order.PAYMENT_STATUS_PARTPAID);
    AdyenLogs.info_log(
        `Partial amount ${customObj.custom.value} received for order number ${order.orderNo} with total amount ${totalAmount}`,
    );
}

/**
 * Recovers a failed order when payment is successful
 * @param {dw.order.Order} order - The order object
 * @param {number} amountPaid - Amount paid
 * @param {number} totalAmount - Total order amount
 */
function handleFailedOrderRecovery(order, amountPaid, totalAmount) {
    if (
        order.status.value === Order.ORDER_STATUS_FAILED &&
        amountPaid === totalAmount
    ) {
        OrderMgr.undoFailOrder(order);
        order.trackOrderChange(
            'Authorisation webhook received for failed order, moving order status to CREATED',
        );
    }
}

/**
 * Handles successful authorization by placing order and updating status
 * @param {dw.order.Order} order - The order object
 * @param {Object} result - Result object to modify
 * @returns {boolean} True if order was successfully placed
 */
function handleSuccessfulAuthorisation(order, result) {
    const hasUsableTransaction = order.getPaymentInstruments().toArray().some(
        (pi) => pi.paymentTransaction &&
            pi.paymentTransaction.paymentProcessor &&
            pi.paymentTransaction.transactionID,
    );
    if (!hasUsableTransaction) {
        AdyenLogs.error_log(`Cannot place order ${order.orderNo}: no usable payment transaction.`);
        return false;
    }
    const placeOrderResult = placeOrder(order);
    if (!placeOrderResult.error) {
        Transaction.wrap(function () {
            order.setPaymentStatus(Order.PAYMENT_STATUS_PAID);
            order.setExportStatus(Order.EXPORT_STATUS_READY);
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_CONFIRMED);
        });
        AdyenLogs.info_log(`Order ${order.orderNo} updated to status PAID.`);
        result.SubmitOrder = true;
        return true;
    }
    return false;
}

/**
 * Handles failed authorization
 * @param {dw.order.Order} order - The order object
 */
function handleFailedAuthorisation(order) {
    AdyenLogs.info_log(`Authorization for order ${order.orderNo} was not successful.`);
    const statusValue = order.status.value;
    if (statusValue === Order.ORDER_STATUS_CREATED) {
        Transaction.wrap(function () {
            order.trackOrderChange('Authorisation refused (success=false), failing order');
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
            order.setPaymentStatus(Order.PAYMENT_STATUS_NOTPAID);
            order.setExportStatus(Order.EXPORT_STATUS_NOTEXPORTED);
            OrderMgr.failOrder(order, false);
        });
    } else if (statusValue === Order.ORDER_STATUS_FAILED) {
        Transaction.wrap(function () {
            order.setConfirmationStatus(Order.CONFIRMATION_STATUS_NOTCONFIRMED);
            order.setPaymentStatus(Order.PAYMENT_STATUS_NOTPAID);
            order.setExportStatus(Order.EXPORT_STATUS_NOTEXPORTED);
        });
    }
}

/**
 * Populates terminal-specific fields for POS payments on the payment instrument: OMS payment
 * method/variant and terminal tracking fields (terminalId, storeId).
 * @param {dw.order.Order} order - The order object
 * @param {Object} additionalData - The additionalData from the webhook payload
 */
function populateTerminalOrderFields(order, additionalData) {
    if (!additionalData || !additionalData.terminalId) {
        return;
    }
    const paymentInstruments = order.paymentInstruments.toArray();
    const paymentInstrument = paymentInstruments.find(
        (pi) => pi.custom.paymentMethodType !== 'giftcard',
    );
    if (!paymentInstrument) {
        return;
    }
    Transaction.wrap(function () {
        if (additionalData.paymentMethod) {
            paymentInstrument.custom.adyenPaymentMethod = additionalData.paymentMethod;
            paymentInstrument.custom[`${constants.OMS_NAMESPACE}__Adyen_Payment_Method`] =
                additionalData.paymentMethod;
        }
        if (additionalData.paymentMethodVariant) {
            paymentInstrument.custom.Adyen_Payment_Method_Variant =
                additionalData.paymentMethodVariant;
            paymentInstrument.custom[
                `${constants.OMS_NAMESPACE}__Adyen_Payment_Method_Variant`
            ] = additionalData.paymentMethodVariant;
        }
        paymentInstrument.custom.terminalId = additionalData.terminalId;
        if (additionalData.store) {
            paymentInstrument.custom.storeId = additionalData.store;
        }
    });
    AdyenLogs.info_log(
        `Terminal payment instrument fields populated for order ${order.orderNo} (terminal ${additionalData.terminalId})`,
    );
}

/**
 * Main handler for AUTHORISATION webhook events
 * @param {Object} params - Handler parameters
 * @param {dw.order.Order} params.order - The order object
 * @param {Object} params.customObj - Custom object from webhook
 * @param {Object} params.result - Result object to modify
 * @param {number} params.totalAmount - Total order amount
 * @returns {Object} Handler result with success status
 */
function handle({order, customObj, result, totalAmount}) {
    AdyenLogs.info_log(`AUTHORIZATION webhook handler called for order ${order.orderNo}`);
    if (isWebhookSuccessful(customObj)) {
        // Persist authorization before any order status changes, including failed-order recovery.
        if (!updatePaymentTransaction(order, customObj, PaymentTransaction.TYPE_AUTH)) {
            AdyenLogs.error_log(`Cannot authorize order ${order.orderNo}: no usable payment instrument or transaction.`);
            return {success: false, isAdyenPayment: true};
        }
        const amountPaid = parseFloat(customObj.custom.value);
        const webhookData = JSON.parse(customObj.custom.log);
        const fraudResultType = webhookData?.additionalData?.fraudResultType;
        if (order.paymentStatus.value === Order.PAYMENT_STATUS_PAID) {
            handleDuplicateCallback(order);
        } else if (amountPaid < totalAmount) {
            handlePartialPayment(order, customObj, totalAmount);
        } else if (fraudResultType === constants.FRAUD_STATUS_AMBER) {
            order.trackOrderChange(
              'Order sent for manual review in Adyen Customer Area',
            );
        } else {
            handleFailedOrderRecovery(order, amountPaid, totalAmount);
            handleSuccessfulAuthorisation(order, result);
        }
        AdyenLogs.info_log(`Payment transaction updated for order ${order.orderNo}`);
        populateTerminalOrderFields(order, webhookData?.additionalData);
        return {success: true, isAdyenPayment: true};
    }
    handleFailedAuthorisation(order);
    return {success: false, isAdyenPayment: true};
}

module.exports = {handle, handleSuccessfulAuthorisation};

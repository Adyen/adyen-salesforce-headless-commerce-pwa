jest.mock('./AUTHORISATION', () => ({
    handleSuccessfulAuthorisation: jest.fn()
}));

const {handleSuccessfulAuthorisation} = require('./AUTHORISATION');
const {handle} = require('./MANUAL_REVIEW_ACCEPT');

function makeOrder() {
    return {
        orderNo: 'ORDER-1',
        trackOrderChange: jest.fn()
    };
}

describe('MANUAL_REVIEW_ACCEPT event handler', () => {
    it.each(['100000', '100001'])('places the order when the accepted amount is %s', (value) => {
        const order = makeOrder();
        const customObj = {custom: {success: 'true', value}};
        const result = {};

        handle({order, customObj, result, totalAmount: 100000});

        expect(order.trackOrderChange).toHaveBeenCalledWith(
            'Manual review is accepted in Adyen Customer Area, placing the order'
        );
        expect(handleSuccessfulAuthorisation).toHaveBeenCalledWith(order, result);
    });

    it.each(['99999', undefined])('does not place the order when the accepted amount is %s', (value) => {
        const order = makeOrder();
        const customObj = {custom: {success: 'true', value}};

        handle({order, customObj, result: {}, totalAmount: 100000});

        expect(handleSuccessfulAuthorisation).not.toHaveBeenCalled();
        expect(order.trackOrderChange).toHaveBeenCalledWith(
            `Manual review accepted for amount ${value}, order total is 100000`
        );
    });

    it('does nothing when the webhook was unsuccessful', () => {
        const order = makeOrder();
        const customObj = {custom: {success: 'false', value: '100000'}};
        const result = {};

        handle({order, customObj, result, totalAmount: 100000});

        expect(order.trackOrderChange).not.toHaveBeenCalled();
        expect(handleSuccessfulAuthorisation).not.toHaveBeenCalled();
    });
});

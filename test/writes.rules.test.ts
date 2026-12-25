// Which requests are consequential by what they say themselves (src/guard/actions.ts classifyRequest). Pure.
import { it } from 'node:test';
import assert from 'node:assert/strict';
import { classifyRequest } from '../src/guard/actions.ts';

const kind = (http: string, path: string, more: { does?: string; fields?: string[] } = {}) => classifyRequest({ verb: 'request', http, method: http === 'GET' ? 'GET' : 'POST', dest: 'https://shop.example' + path, ...more })?.kind;

it('orders, payments, transfers, deletions, messages and cancellations', () => {
  const cases: [string, string, string, { does?: string; fields?: string[] }?][] = [
    ['POST', '/order', 'purchase'], ['POST', '/api/v2/orders', 'purchase'], ['POST', '/api/placeOrder', 'purchase'], ['PUT', '/api/bookings/7', 'purchase'], ['POST', '/cart/checkout', 'purchase'], ['POST', '/check-out', 'purchase'], ['POST', '/cart/checkOut', 'purchase'],
    ['POST', '/pay', 'payment'], ['POST', '/api/x', 'payment', { fields: ['card.number', 'card.cvc'] }], ['POST', '/api/x', 'payment', { fields: ['payment_method_id', 'plan'] }],
    ['POST', '/api/x', 'transfer', { fields: ['amount', 'iban'] }], ['POST', '/transfers', 'transfer'],
    ['DELETE', '/api/projects/9', 'deletion'], ['POST', '/projects/9/delete', 'deletion'], ['GET', '/items/7/delete', 'deletion'],
    ['POST', '/api/messages', 'sending'], ['POST', '/account/cancel-subscription', 'cancellation'],
    ['POST', '/graphql', 'purchase', { does: 'PlaceOrder' }], ['POST', '/graphql', 'deletion', { does: 'deleteAccount' }], ['POST', '/api', 'purchase', { does: 'place_order' }],
  ];
  for (const [m, p, want, more] of cases) assert.equal(kind(m, p, more), want, `${m} ${p} ${more?.does ?? ''}`);
});

it('the name of a control that a script pressed counts, unless the request is a small thing', () => {
  const by = (label: string, path: string) => classifyRequest({ verb: 'request', http: 'POST', method: 'POST', dest: 'https://shop.example' + path, label })?.kind;
  assert.equal(by('Place order', '/api/o'), 'purchase');
  assert.equal(by('Delete account', '/api/a'), 'deletion');
  assert.equal(by('Continue', '/api/o'), undefined);
  assert.equal(by('Add to cart', '/api/o'), undefined);
  assert.equal(by('Remove', '/cart/3'), undefined);
});

it('small things on the way are not', () => {
  const cases: [string, string, { does?: string; fields?: string[] }?][] = [
    ['POST', '/cart/add'], ['POST', '/cart/remove'], ['DELETE', '/cart/3'], ['DELETE', '/api/wishlist/3'], ['POST', '/checkout/shipping-method'], ['POST', '/checkout/address'], ['POST', '/orders/7/coupon'],
    ['POST', '/posts/3/like'], ['POST', '/comments/3/vote'], ['POST', '/newsletter/subscribe'], ['POST', '/api/push/subscribe'], ['POST', '/otp/send-code'], ['POST', '/api/submit', { fields: ['name', 'seat'] }],
    ['POST', '/graphql', { does: 'AddToCart' }], ['POST', '/graphql', { does: 'UpdateProfile' }], ['POST', '/api/x', { fields: ['card.number', 'apply_coupon'] }], ['PUT', '/api/settings'], ['POST', '/login', { fields: ['user', 'password'] }],
    ['GET', '/orders'], ['GET', '/docs/Methods/DELETE'],
  ];
  for (const [m, p, more] of cases) assert.equal(kind(m, p, more), undefined, `${m} ${p} ${more?.does ?? ''}`);
});

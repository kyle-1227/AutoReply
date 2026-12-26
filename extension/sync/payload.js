// Explicit allow-list. No cookies, signed URLs, order numbers, draft text,
// operator search strings or product knowledge documents leave the store.
export function envelope({ item, shop, row }) {
  const { id, product, created, observed, unread, lastSeen, rating, reply, follow, notes, events } = row;
  return {
    shop: { platform: shop.platform, market: shop.market, shopId: shop.shopId },
    enterprise: item.enterprise,
    eventId: item.eventId,
    revision: item.revision,
    review: {
      id,
      product,
      created,
      observed,
      rating,
      unread,
      lastSeen,
      reply,
      follow,
      notes,
      events,
      orderRef: row.order?.id && !row.order.conflict ? row.order.ref : undefined,
      versions: row.versions.map(({ rating, text, extra, at, modified, changes, media }) => ({
        rating,
        text,
        extra,
        at,
        modified,
        changes,
        media: media.map((m) => m.kind),
      })),
    },
  };
}

// Both ends enforce this boundary, including nested operator events.
const reply = { status: 1, text: 1, time: 1, removed: 1 };
const follow = { state: 1, subject: 1, result: 1, due: 1, started: 1, at: 1 };
const shape = {
  shop: { platform: 1, market: 1, shopId: 1 },
  enterprise: 1,
  eventId: 1,
  revision: 1,
  review: {
    id: 1,
    product: { productId: 1, skuId: 1, title: 1, variant: 1, sellerSku: 1, model: 1 },
    created: 1,
    observed: 1,
    rating: 1,
    unread: 1,
    lastSeen: 1,
    reply,
    follow,
    orderRef: 1,
    notes: [{ id: 1, at: 1, edited: 1, text: 1 }],
    events: [{ kind: 1, at: 1, reply, follow, noteId: 1 }],
    versions: [{ rating: 1, text: 1, extra: 1, at: 1, modified: 1, changes: [1], media: [1] }],
  },
};
function fits(value, schema) {
  if (schema === 1) return value == null || ["number", "boolean", "string"].includes(typeof value);
  if (Array.isArray(schema)) return Array.isArray(value) && value.every((x) => fits(x, schema[0]));
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.entries(value).every(([key, v]) => Object.hasOwn(schema, key) && fits(v, schema[key]))
  );
}
export function isEnvelope(value) {
  return !!(
    fits(value, shape) &&
    value.review?.versions?.length &&
    value.review.versions.every((v) => v.media?.every((m) => ["image", "video"].includes(m)))
  );
}

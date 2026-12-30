// The CLI ships in dist without docs. A static import embeds the same JSON
// that editors can use directly in a checkout.
export { default as timelineSchema } from '../../docs/capture-timeline.schema.json' with { type: 'json' };

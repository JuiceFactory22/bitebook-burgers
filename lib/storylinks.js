// Instagram story links (Will, Dec 5, 2026): getbitebook.com/s/<city>/<restaurant>
// Each restaurant story on the city accounts has a link sticker to its city's buy page at the story price.
// The restaurant part is only a tag, so every visit and sale traces back to the story that sent it.
// Like the follower page (lib/dmlinks.js): no Meta pixel and sales are never reported to Meta, so ad numbers stay clean.
import { scheduledPrice } from './config.js';

// Story price: this % off today's price (Will, Dec 5: 25%), so it keeps up with the scheduled price drops
export const STORY_DISCOUNT_PCT = 0; // Will, Dec 16: one $9.99 price for everyone (was 25% off)
export const storyPriceCents = (ev) => Math.round((Number(scheduledPrice(ev)) || 0) * (100 - STORY_DISCOUNT_PCT) / 100);

// The restaurant tag from the link, e.g. "sportsbook". Anything odd becomes "story".
export function storyTag(raw) {
  const t = String(raw || '').toLowerCase().trim().replace(/[^a-z0-9-]/g, '').slice(0, 40);
  return t || 'story';
}

// Stored as the sale's source (checkouts.source, Stripe metadata), e.g. "igstory-sportsbook"
export const storySource = (tag) => `igstory-${storyTag(tag)}`;

import { probeProduct } from "../church-transcribe/harness.ts";
import { driveDeck } from "./driver.ts";
import { faults } from "./faults.ts";

const observe = ["place", "onAir", "slides", "deckOnline", "deckPlace", "deckOnAir", "deckSlides"];
const src = "integrations/streamdeck/src";

await probeProduct(import.meta.dir, observe, faults, "the Stream Deck keys showed the slide that was on air through selecting, clearing, editing and a lost line", async (product, cases) => {
	product.source(`${src}/api.ts`);
	return driveDeck([product.source(`${src}/connection.ts`), product.source(`${src}/keys.ts`)], product.scratch, cases.map(({ actions }) => actions));
});

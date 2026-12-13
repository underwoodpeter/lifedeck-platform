// Personal Items (Stage 3.3): shared, non-UI definitions.
// The same items, one identity, as other dashboards would show them (§18.13):
// filters over the one plan, never copies.
export const ITEM_VIEWS = {
  systems: { title: "Items in Systems", match: e => ["computer", "network"].includes(e.category) },
  home: { title: "Items at home", match: e => ["home_equipment", "network"].includes(e.category) || e.attributes?.partOfBuilding },
  finance: { title: "Items with purchases or coverage", match: e => !!(e.attributes?.purchased || e.attributes?.warrantyEnd) },
  travel: { title: "Travel items", match: e => ["travel_equipment", "mobile", "wearable"].includes(e.category) },
  health: { title: "Health items", match: e => e.category === "wearable" },
};
export const itemsOf = data => (data?.groups || []).flatMap(g => g.body.entities).filter(e => e.type === "item");


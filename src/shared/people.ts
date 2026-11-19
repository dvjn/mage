// How a person is named: by name where people read it, and in text written for the model by name
// and their handle, which tells apart people of one name, never changes, and is what memory about
// a person records. Someone gone from the org altogether has no name.

export function personName(person: { name: string | null }) {
  return person.name ?? "(former member)";
}

// A person as the model reads them, like `Ada Lovelace (u:7KQ2M9)`.
export function personLabel(person: { name: string | null; handle?: string | null }) {
  const name = personName(person);
  return person.handle ? `${name} (u:${person.handle})` : name;
}

// The handle a text names a person by: `u:7KQ2M9`, `7KQ2M9`, or a label that ends with one.
export function handleIn(text: string) {
  const found = /^(?:.*\(\s*)?(?:u:)?([0-9A-Z]{6,})\s*\)?$/i.exec(text.trim());
  return found ? found[1]!.toUpperCase() : null;
}

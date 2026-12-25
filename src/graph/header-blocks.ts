// The blocks of a document's header that may go to the server: a table of short names, each with a small whole number, and
// words of a closed list. Which block, which names and which words, the project's profile says; this file knows none.
// The profile is a file of the folder, that anyone may have written, so what it may ask for has a ceiling here that it
// cannot raise. What goes is only names and words that the profile itself has, and the numbers: never a text of the
// document. A block goes whole, or not at all.

/** The ceiling: of the blocks, of the names of one, of the numbers, and of the words of a list. */
export const BLOCK_LIMITS = { blocks: 2, names: 20, wordLists: 3, wordsPerList: 8, level: 5 } as const; // prettier-ignore
/** The only form of a name and of a word: short, lower case, with no space nor mark. */
const SHORT_NAME = /^[a-z][a-z0-9_]{0,23}$/;

export interface HeaderBlock {
  /** The names that must all be there, each with a whole number from 0 to `max`. */
  readonly levels: ReadonlySet<string>;
  readonly max: number;
  /** The names that may be there, each with one of its words. */
  readonly words: ReadonlyMap<string, ReadonlySet<string>>;
}

const isTable = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isListOf = (value: unknown, most: number): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= most &&
  value.every((one) => typeof one === "string" && SHORT_NAME.test(one));

function blockOf(raw: unknown): HeaderBlock | null {
  if (!isTable(raw) || !isListOf(raw["levels"], BLOCK_LIMITS.names)) return null;
  const { max, words = {} } = raw;
  if (!Number.isInteger(max) || (max as number) < 1 || (max as number) > BLOCK_LIMITS.level) return null; // prettier-ignore
  if (!isTable(words) || Object.keys(words).length > BLOCK_LIMITS.wordLists) return null;
  const lists = new Map<string, ReadonlySet<string>>();
  for (const [name, list] of Object.entries(words)) {
    if (!SHORT_NAME.test(name) || !isListOf(list, BLOCK_LIMITS.wordsPerList)) return null;
    lists.set(name, new Set(list));
  }
  const levels = new Set(raw["levels"]);
  if (levels.size + lists.size > BLOCK_LIMITS.names || [...lists.keys()].some((name) => levels.has(name))) return null; // prettier-ignore
  return { levels, max: max as number, words: lists };
}

/** The blocks a profile asks for (`header_blocks`), by the key of the header. One past the ceiling is as if not asked. */
export function headerBlocks(raw: unknown): ReadonlyMap<string, HeaderBlock> {
  const found = new Map<string, HeaderBlock>();
  if (!isTable(raw) || Object.keys(raw).length > BLOCK_LIMITS.blocks) return found;
  for (const [key, one] of Object.entries(raw)) {
    const block = blockOf(one);
    if (block) found.set(key, block);
  }
  return found;
}

/** The block as a list of `name:value`, in the order of the names; `undefined` when anything of it is not as asked. */
export function blockValue(value: unknown, block: HeaderBlock | undefined): string[] | undefined {
  if (!block || !isTable(value)) return undefined;
  const out: string[] = [];
  for (const [name, one] of Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    const isLevel = block.levels.has(name) && Number.isInteger(one) && (one as number) >= 0 && (one as number) <= block.max; // prettier-ignore
    if (!isLevel && !(typeof one === "string" && block.words.get(name)?.has(one))) return undefined;
    out.push(`${name}:${one as number | string}`);
  }
  if ([...block.levels].some((name) => !Object.hasOwn(value, name))) return undefined;
  return out;
}

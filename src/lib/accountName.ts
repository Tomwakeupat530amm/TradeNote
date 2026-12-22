/** `base`, or the first free "base #2", "#3"... when an account (archived too) already has it. */
export function nextAccountName(base: string, taken: readonly string[]): string {
  let name = base;
  for (let n = 2; taken.includes(name); n++) name = `${base} #${n}`;
  return name;
}

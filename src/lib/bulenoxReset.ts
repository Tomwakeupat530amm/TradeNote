import { nextAccountName } from "@/lib/accountName";
import { isAccountArchived, type Account } from "@/store/useAccountStore";

/** Bulenox Qualification reset price; a Master reset is priced per account, so the field stays editable. */
export const BULENOX_RESET_FEE = 78;

export function canResetAccount(account: Account): boolean {
  return /bulenox/i.test(account.type) && !isAccountArchived(account);
}

/** The fresh account replacing `old`: same rules and starting balance, no broker match, cost = the reset fee. */
export function buildBulenoxResetAccount(
  old: Account,
  takenNames: readonly string[],
  fee: number,
): Omit<Account, "id"> {
  const rules = structuredClone(old.rules);
  delete rules.brokerMatch;
  delete rules.archived;
  const base = old.name.replace(/ #\d+$/, "");
  return {
    name: nextAccountName(base, [...takenNames, base]),
    type: old.type,
    initialBalance: old.initialBalance,
    purchaseCost: fee,
    rules,
  };
}

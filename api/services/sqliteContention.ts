/** A contending poller yields until its next tick; other database errors escape. */
export function claimOrYieldOnBusy<T>(claim:()=>T):T|null {
  try { return claim(); }
  catch(error) {
    let current:unknown=error;
    for(let depth=0;depth<8 && current && typeof current==="object";depth++) {
      const item=current as {code?:unknown;cause?:unknown};
      if(typeof item.code==="string" && (item.code==="SQLITE_BUSY" || item.code.startsWith("SQLITE_BUSY_")))return null;
      current=item.cause;
    }
    throw error;
  }
}

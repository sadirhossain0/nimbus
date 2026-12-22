/**
 * Lets the app use a Telegram client before it's connected: calls made meanwhile wait for `link`
 * and then go ahead, or fail with its error. Once `link` has settled, calls go straight through
 * (so reconnecting later works as usual).
 */
interface Client { invoke(...a: any[]): Promise<any>; getSender(...a: any[]): Promise<any> }

/** Everything the app asks Telegram goes through these two. `start` connects; it gets an `invoke` that does not wait. */
export function holdCalls(client: Client, start: (invoke: Client["invoke"]) => Promise<unknown>): Promise<unknown> {
  const invoke = client.invoke.bind(client);
  const getSender = client.getSender.bind(client);
  let settled = false;
  const link = start(invoke);
  const done = () => void (settled = true);
  link.then(done, done);
  const held = (call: (...a: any[]) => Promise<any>) => async (...a: any[]) => {
    if (!settled) await link;
    return call(...a);
  };
  client.invoke = held(invoke);
  client.getSender = held(getSender);
  return link;
}

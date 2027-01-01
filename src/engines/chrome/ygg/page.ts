// The extension's page port, backed by an object in one isolated top-frame world.
// The object id is document-specific. Never put a fill in an expression, script,
// binding, exception, or the regular AgentSurf action stream.
import { randomUUID } from 'node:crypto';
import type { CdpSession } from '../cdp.ts';
import { pageSource, type Message } from './extension.mjs';

export async function pagePort(s: CdpSession, connect: (port: object) => void, failed: () => void) {
  const name = 'ygg_' + randomUUID().replaceAll('-', '');
  const off: (() => void)[] = [];
  let current: { context: number; gone: () => void; receive: (m: Message) => void } | undefined;
  let closed = false;
  await s.send('Runtime.addBinding', { name, executionContextName: name });
  off.push(s.on('Runtime.bindingCalled', p => {
    if (p.name !== name || !current || p.executionContextId !== current.context) return;
    try {
      const m = JSON.parse(p.payload);
      if (m === null) current.gone();
      else current.receive(m);
    } catch { failed(); }
  }));
  off.push(s.on('Runtime.executionContextDestroyed', p => {
    if (current?.context === p.executionContextId) current?.gone();
  }));
  off.push(s.on('Runtime.executionContextsCleared', () => current?.gone()));
  return {
    async executeScript() {
      const { frameTree } = await s.send('Page.getFrameTree');
      const { executionContextId: contextId } = await s.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: name });
      // Keep the extension globals local to this world, even on repeated calls.
      const expression = `(() => {
        let receive, close;
        const post = globalThis.${name};
        const port = {
          onMessage: {addListener: f => receive = f},
          onDisconnect: {addListener: f => close = f},
          postMessage: m => post(JSON.stringify(m)), disconnect: () => post('null')
        };
        globalThis.browser = {runtime: {connect: () => port}};
        ${pageSource}
        return {send: m => m ? receive(m) : close(), origin: location.origin};
      })()`;
      const { result, exceptionDetails } = await s.send('Runtime.evaluate', { expression, contextId });
      if (exceptionDetails || !result.objectId) throw Error('page unavailable');
      const call = (m: Message | null) => s.send('Runtime.callFunctionOn', {
        objectId: result.objectId, functionDeclaration: 'function(m){ this.send(m) }', arguments: [{ value: m }],
      }, 2000);
      const origin = new URL(frameTree.frame.url).origin;
      const check = await s.send('Runtime.callFunctionOn', {
        objectId: result.objectId, functionDeclaration: 'function(){ return this.origin }', returnByValue: true,
      });
      if (closed || current || origin !== check.result.value) {
        await call(null).catch(() => {});
        throw Error('document changed');
      }
      let disconnected = () => {};
      const state = {
        context: contextId, receive: (_: Message) => {},
        gone() {
          if (current !== state) return;
          current = undefined;
          disconnected();
        },
      };
      current = state;
      connect({
        sender: { tab: { id: 1 }, frameId: 0, origin, url: frameTree.frame.url },
        onMessage: { addListener: (f: typeof state.receive) => state.receive = f },
        onDisconnect: { addListener: (f: typeof disconnected) => disconnected = f },
        postMessage(m: Message) {
          if (current !== state) throw Error('document changed');
          void call(m).then(r => { if (r.exceptionDetails) failed(); }, () => { if (current === state) failed(); });
        },
        disconnect() {
          state.gone();
          void call(null).then(() => s.send('Runtime.releaseObject', { objectId: result.objectId })).catch(() => {});
        },
      });
    },
    async dispose() {
      closed = true;
      for (const remove of off) remove();
      await s.send('Runtime.removeBinding', { name }, 1000).catch(() => {});
    },
  };
}

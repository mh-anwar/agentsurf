// Which shops' tools does agentsurf see? A yes/no per shop: what a normal open() says, what the browser's open() says,
// how many tools() lists, and how many the page itself reports.   node bench/webmcp/shops.ts www.wyze.com …
import { createAgentsurf } from '../../src/index.ts';

const rt = await createAgentsurf({ store: 'memory:', atlas: false });
const ASK = `await (async()=>{const m=document.modelContext;for(let i=0;m&&i<30&&!(await m.getTools()).length;i++)await new Promise(r=>setTimeout(r,100));return m?(await m.getTools()).length:0})()`;
const queue = process.argv.slice(2);
const line = (t: string) => /^note: (this page offers tools[^\n]*)/m.exec(t)?.[1] ?? 'nothing';
await Promise.all(
  [0, 1].map(async () => {
    for (let h; (h = queue.shift()); ) {
      const plain = (await rt.run(`${h} plain`, `open('https://${h}/')`)).text;
      const real = (await rt.run(h, `engine('chrome'); open('https://${h}/')`)).text;
      const listed = (await rt.run(h, 'tools()')).text;
      const own = (await rt.run(h, `peek(${JSON.stringify(ASK)})`)).text.trim().split('\n').pop();
      const n = listed.split('\n').filter((l) => /^(?!call\()[\w.-]+\(/.test(l)).length;
      console.log(JSON.stringify({ shop: h, open: line(plain) !== 'nothing', browser: line(real).includes(': '), names: line(real).replace(/^.*?: |;.*$/g, ''), listed: n, page: Number(own), refused: /local_rate_limited|\b(?:429|403)\b/.test(plain.slice(0, 400)) || undefined }));
    }
  }),
);
await rt.close();

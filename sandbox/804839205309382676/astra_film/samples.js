const base='https://github.com/sgossner/VSCO-2-CE/tree/master/';
async function list(d){const r=await fetch(base+encodeURI(d),{signal:AbortSignal.timeout(9000)}), s=await r.text();const names=Array.from(new Set(Array.from(s.matchAll(/\x22path\x22:\x22([^\x22]+)/g),m=>m[1]).filter(x=>x.startsWith(d+'/')).map(x=>x.substring(d.length+1))));console.log(d,r.status,names.length,names.filter((v,i)=>i<10||i===Math.floor(names.length/2)||i===names.length-1).join(' | '))}
Promise.all(process.argv.slice(2).map(list)).catch(e=>console.log(e.message))

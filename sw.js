// Service worker de la app de registro de parcelas Biofábrica (v2.1).
// - La página se pide primero a internet (así siempre sale la versión nueva); sin señal abre la copia guardada.
// - Bibliotecas: se guardan en caché.
// - Mapa satelital: se guardan las imágenes que ya se vieron con señal (hasta ~3000), para poder
//   ver la zona después aunque no haya internet.
// - Registros pendientes: cuando regresa la señal (evento "sync", Android/Chrome) se envían a la hoja
//   de Google aunque la app esté cerrada.
const CACHE='bf-parcelas-v2.4';
const TILES='bf-mapa-v1';
const MAX_TILES=3000;
const CORE=['./','./index.html','./manifest.webmanifest','./icon-192.png','./icon-512.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'];

self.addEventListener('install',e=>{e.waitUntil(caches.open(CACHE).then(c=>Promise.all(CORE.map(u=>c.add(u).catch(()=>{})))).then(()=>self.skipWaiting()));});
self.addEventListener('activate',e=>{e.waitUntil(caches.keys().then(ks=>Promise.all(ks.filter(k=>k!==CACHE&&k!==TILES).map(k=>caches.delete(k)))).then(()=>self.clients.claim()));});

let tileCount=0;
async function trimTiles(){
  const c=await caches.open(TILES);const ks=await c.keys();
  if(ks.length>MAX_TILES){for(const k of ks.slice(0,ks.length-MAX_TILES))await c.delete(k);}
}
self.addEventListener('fetch',e=>{
  const req=e.request;if(req.method!=='GET')return;
  const url=new URL(req.url);
  if(/nominatim/.test(url.host))return;                       // municipio/estado: siempre de internet
  if(/arcgisonline/.test(url.host)){                          // mapa: caché primero, luego internet
    e.respondWith(caches.open(TILES).then(c=>c.match(req).then(hit=>hit||fetch(req).then(r=>{
      if(r.ok||r.type==='opaque'){c.put(req,r.clone());if(++tileCount%200===0)trimTiles();}
      return r;}))));
    return;
  }
  if(req.mode==='navigate'||url.origin===location.origin){
    e.respondWith(fetch(req).then(r=>{const cp=r.clone();caches.open(CACHE).then(c=>c.put(req,cp));return r;})
      .catch(()=>caches.match(req).then(r=>r||caches.match('./index.html'))));
    return;
  }
  if(/cdnjs\.cloudflare\.com/.test(url.host)){
    e.respondWith(caches.match(req).then(r=>r||fetch(req).then(n=>{const cp=n.clone();caches.open(CACHE).then(c=>c.put(req,cp));return n;})));
  }
});

// ── Envío de registros pendientes (misma cola que usa la página: IndexedDB bf_parcelas/pendientes)
function qOpen(){return new Promise((res,rej)=>{const r=indexedDB.open('bf_parcelas',1);r.onupgradeneeded=()=>r.result.createObjectStore('pendientes',{keyPath:'regId'});r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
async function enviarPendientes(){
  const db=await qOpen();
  const items=await new Promise(res=>{const r=db.transaction('pendientes').objectStore('pendientes').getAll();r.onsuccess=()=>res(r.result||[]);r.onerror=()=>res([]);});
  const ok=[];let fallo=false;
  for(const it of items){
    try{
      const r=await fetch(it.url,{method:'POST',headers:{'Content-Type':'text/plain;charset=utf-8'},body:JSON.stringify(it)});
      const j=await r.json();
      if(j&&j.ok){await new Promise(res=>{const tx=db.transaction('pendientes','readwrite');tx.objectStore('pendientes').delete(it.regId);tx.oncomplete=res;tx.onerror=res;});ok.push(it.regId);}
      else fallo=true;
    }catch(e){fallo=true;}
  }
  if(ok.length){const cs=await self.clients.matchAll();cs.forEach(c=>c.postMessage({tipo:'enviados',ids:ok}));}
  if(fallo)throw new Error('pendientes');   // el navegador vuelve a intentar más tarde
}
self.addEventListener('sync',e=>{if(e.tag==='enviar-registros')e.waitUntil(enviarPendientes());});

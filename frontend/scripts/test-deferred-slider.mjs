import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const source = await readFile(new URL('../src/features/audio/DeferredSlider.tsx', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX } }).outputText;
const slots=[]; let cursor=0, effects=[];
const react={
 useState(value) { const i=cursor++; if (!(i in slots)) slots[i]=value; return [slots[i], value => slots[i]=value]; },
 useRef(value) { const i=cursor++; return slots[i] ??= {current:value}; },
 useEffect(fn,deps) { const i=cursor++; if (!slots[i] || deps.some((v,j)=>v!==slots[i][j])) {slots[i]=deps;effects.push(fn);} },
};
const jsx=(type,props)=>({type,props}); const exports={};
new Function('require','exports',code)(name=>name==='react'?react:{jsx,jsxs:jsx},exports);
const calls=[]; let current='track-a', ready=true, finish;
const props={name:'timeline',min:0,max:100,value:10,disabled:false,sourceKey:'track-a',currentSource:()=>current,canCommit:()=>ready,commit:v=>{calls.push(v);return new Promise(resolve=>finish=resolve);}};
function render() {cursor=0;effects=[];const tree=exports.DeferredSlider(props);effects.forEach(fn=>fn());return tree.props.children[1].props;}
const point=n=>({clientX:8+n,pointerId:1,preventDefault(){},currentTarget:{focus(){},setPointerCapture(){},getBoundingClientRect:()=>({left:0,width:116})}});
const settle=async()=>{await Promise.resolve();await Promise.resolve();await Promise.resolve();await Promise.resolve();};
let input=render();input.onPointerDown(point(20));
for(const n of [30,40,65]) { input.onPointerMove(point(n)); input=render(); }
assert.equal(input.value,65);assert.deepEqual(calls,[],'Pointer motion must not send transport commands or depend on native range input');
props.value=12;input=render();assert.equal(input.value,65,'Live samples must not overwrite the drag');
input.onPointerUp(point(70));input.onLostPointerCapture();input.onBlur();await settle();assert.deepEqual(calls,[70]);
props.disabled=true;input=render();assert.equal(input.value,70,'Keep the requested target while awaiting acknowledgement');
props.value=15;input=render();assert.equal(input.value,70,'Late old playback samples must not cause a backward jump');
props.value=70;finish(true);await settle();input=render();assert.equal(input.value,70);
props.disabled=false;input=render();input.onPointerDown(point(80));input.onPointerCancel();input.onPointerUp(point(90));await settle();assert.deepEqual(calls,[70]);
input=render();input.onKeyDown({key:'ArrowRight'});input.onInput({currentTarget:{value:'55'}});input.onKeyUp({key:'ArrowRight'});input.onBlur();await settle();assert.deepEqual(calls,[70,55]);finish(false);await settle();
input=render();input.onPointerDown(point(99));current='track-b';input.onPointerUp(point(99));await settle();assert.deepEqual(calls,[70,55]);
current='track-a';input=render();input.onPointerDown(point(65));ready=false;input.onPointerUp(point(65));await settle();assert.deepEqual(calls,[70,55]);
console.log('External slider: explicit pointer geometry, final release target, asynchronous acknowledgement without rebound, cancellation, keyboard batching and stale-source guards passed.');

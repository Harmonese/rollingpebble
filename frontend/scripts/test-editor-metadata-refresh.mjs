import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import ts from 'typescript';
const source=await readFile(new URL('../src/features/lyrics/LyricsEditor.tsx',import.meta.url),'utf8');
const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText;
const slots=[];let cursor=0,effect;
const react={useRef:value=>slots[cursor++]??={current:value},useEffect:fn=>effect=fn};
const exports={};new Function('require','exports',code+'\nexports.useDefaultValue=useDefaultValue;')(name=>name==='react'?react:{},exports);
const input={value:'Song A',selectionStart:3,selectionEnd:3,setSelectionRange(a,b){this.selectionStart=a;this.selectionEnd=b;}};
const ref={current:input};globalThis.document={activeElement:input};
function update(value){cursor=0;exports.useDefaultValue(value,ref);effect();}
update('Song A');update('Song B');
assert.equal(input.value,'Song B','Focus retained when switching to the music app must not freeze an untouched metadata field');
assert.equal(input.selectionStart,3);
input.value='Uncommitted text';update('Song C');assert.equal(input.value,'Uncommitted text','Keep actual unsaved edits');
document.activeElement=null;update('Song D');assert.equal(input.value,'Song D');
delete globalThis.document;
console.log('Editor metadata: focused untouched fields refresh on song changes; real drafts and caret position remain protected.');

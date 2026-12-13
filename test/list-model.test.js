import test from 'node:test';import assert from 'node:assert/strict';
import {parseImport,parseDelimited,compileQuestions,validateList,validateCard,exportList,mergeCards} from '../public/js/list-model.js';
const list=cards=>({title:'Spanish review',description:'',cards});
const pair=(prompt,answer)=>validateCard({type:'pair',prompt,answer});
test('Conjuguemos colon pairs preserve accents and colons in definitions',()=>{const r=parseImport('niño:boy\nhora:time: hour');assert.equal(r.format,'colon');assert.equal(r.cards[0].prompt,'niño');assert.equal(r.cards[1].answer,'time: hour');});
test('spreadsheet tabs with and without headers use left prompt and right answer',()=>{for(const s of ['Spanish\tEnglish\nhola\thello','hola\thello']){const r=parseImport(s);assert.equal(r.cards.length,1);assert.equal(r.cards[0].answer,'hello');}});
test('CSV handles quoted commas, CRLF and multiline prompts',()=>{const r=parseImport('Prompt,Answer\r\n"Hola, mundo","Hello, world"\r\n"Two\nlines",yes');assert.equal(r.cards.length,2);assert.equal(r.cards[0].answer,'Hello, world');assert.equal(r.cards[1].prompt,'Two\nlines');});
test('headerless comma and semicolon pairs work',()=>{assert.equal(parseImport('hola,hello\nadiós,goodbye').cards.length,2);assert.equal(parseImport('Prompt;Answer\nhola;hello').cards[0].answer,'hello');});
test('Blooket gaps retain the original correct option indices',()=>{const r=parseImport('Question Text,Answer 1,Answer 2,Answer 3,Correct Answer(s)\nTest,a,,c,3');assert.deepEqual(r.cards[0].choices,['a','c']);assert.deepEqual(r.cards[0].correct,[1]);});
test('multiple correct answers and Gimkit distractors are preserved',()=>{const r=parseImport('Question Text,Answer 1,Answer 2,Answer 3,Correct Answer(s)\nTest,a,b,c,"1,3"');assert.deepEqual(r.cards[0].correct,[0,2]);const g=parseImport('Question,Correct Answer,Incorrect Answer 1,Incorrect Answer 2\nHola,hello,bye,thanks');assert.deepEqual(g.cards[0].choices,['hello','bye','thanks']);});
test('bad rows are reported, not silently imported; blank correct target is rejected',()=>{const r=parseImport('Prompt,Answer\nhola,hello\nadiós,');assert.equal(r.cards.length,1);assert.equal(r.errors.length,1);assert.equal(r.errors[0].line,3);const q=parseImport('Question,Answer 1,Answer 2,Answer 3,Correct Answer(s)\nT,a,,c,2');assert.equal(q.errors.length,1);});
test('URLs are optional and script or credential URLs are rejected',()=>{for(const url of ['javascript:alert(1)','https://name:secret@example.org/a.png']){const r=parseImport(`Question,Correct Answer,Image URL\nT,A,${url}`);assert.equal(r.errors.length,1);}const r=parseImport('Question,Correct Answer,Image URL,Image Alt\nT,A,https://example.org/a.png,Picture');assert.equal(r.cards[0].imageAlt,'Picture');});
test('JSON and CSV exports round trip explicit choices and pairs',()=>{const original=list([pair('niño','boy'),validateCard({type:'choice',prompt:'Two?',choices:['a','b','c'],correct:[1,2]})]);for(const format of ['json','csv']){const imported=parseImport(exportList(original,format),format);assert.equal(imported.errors.length,0);assert.equal(imported.cards[0].answer,'boy');assert.deepEqual(imported.cards[1].correct,[1,2]);}});
test('CSV formula-like text is protected and restored on reimport',()=>{const original=list([pair('=2+2','@value')]);const csv=exportList(original,'csv');assert.match(csv,/'=2\+2/);const r=parseImport(csv);assert.equal(r.cards[0].prompt,'=2+2');assert.equal(r.cards[0].answer,'@value');});
test('duplicate handling is explicit and replacement does not mutate originals',()=>{const a=pair('hola','hello'),b=pair('adiós','goodbye');const r=mergeCards([a],[a,b],{skipDuplicates:true});assert.equal(r.skipped,1);assert.equal(r.cards.length,2);assert.equal(mergeCards([a],[b],{replace:true}).cards.length,1);assert.equal(a.prompt,'hola');});
test('compiled snapshots retain stable IDs and have independent arrays',()=>{const a=pair('hola','hello'),b=pair('adiós','goodbye'),original=list([a,b]),q=compileQuestions(original);assert.equal(q[0].cardId,a.id);original.cards[0].answer='changed';assert.equal(q[0].answers[0],'hello');});
test('empty drafts may be saved, but cannot start a game',()=>{assert.equal(validateList(list([])).cards.length,0);assert.throws(()=>compileQuestions(list([])),/Add cards/);});
test('pair distractors exclude alternate accepted answers',()=>{const a=validateCard({prompt:'auto',answer:'car',alternatives:['automobile']}),b=pair('coche','automobile');assert.throws(()=>compileQuestions(list([a,b])),/distractor/);});
test('limits and malformed quoting fail before import',()=>{assert.throws(()=>parseDelimited('Prompt,Answer\n"Unclosed,test'),/not closed/);assert.throws(()=>parseImport('x'.repeat(1000001)),/1 MB/);assert.throws(()=>validateList(list(Array.from({length:251},(_,i)=>pair(String(i),'a')))),/250/);});
test('current and legacy CSV headers preserve protected card text',()=>{
 const csv=exportList(list([pair('=2+2','@value')]),'csv');
 assert.match(csv,/Juegos TW Safe Text/);
 for(const file of [csv,csv.replace('Juegos TW Safe Text','QuizDock Safe Text')]){
  const result=parseImport(file,'csv');
  assert.equal(result.errors.length,0);
  assert.equal(result.cards[0].prompt,'=2+2');
  assert.equal(result.cards[0].answer,'@value');
 }
});

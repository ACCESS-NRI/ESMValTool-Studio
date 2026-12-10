const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const code = fs.readFileSync(require('node:path').join(__dirname, '../web/native.js'), 'utf8');
class Element {
  constructor(value = '') { this.value = value; this.handlers = {}; this.children = []; this.isConnected = true; }
  addEventListener(type, handler) { this.handlers[type] = handler; }
  replaceChildren(...children) { this.children = children; this.value = children[0]?.value || ''; }
  add(option) { this.children.push(option); if (this.children.length === 1) this.value = option.value; }
  append(child) { this.children.push(child); }
  querySelector(selector) { return this.elements[selector]; }
}
function setup() {
  const panel = new Element(); panel.elements = Object.fromEntries(['location','status','choices','load','settings','entry','entry-detail','target'].map(n=>[`.native-${n}`,new Element()]));
  const form = new Element(); form.elements = {'.dataset-source':new Element('published'),'.dataset-manual':new Element(),'.dataset-native':panel};
  const values = {host:'gadi.nci.org.au',config_dir:'/run/config',moppy_source:'/moppy/src'};
  const facets = {dataset:'ACCESS-CM3',project:'native_cm3',short_name:'thetao',mip:'Omon',exp:'PD-control',grid:'mom6-t',ensemble:'native',frequency:'mon',version:'section',timerange:'1986/2005'};
  const listing = {entries:[{facets,selection:{},file_count:20,missing_count:0}],errors:[],storage:['gdata/zv30']};
  const elements = {storage:new Element('')}; const changes=[];
  const context = vm.createContext({document:{addEventListener(){},createElement:()=>new Element()},
    Option:class {constructor(text,value){this.text=text;this.value=value;}},
    FormData:class {constructor(form){this.form=form;} entries(){return Object.entries(this.form.data);}},
    settings:()=>({...values}), post:async()=>listing, state:{summary:{graph:{variables:[{id:'d/temp',diagnostic:'d',name:'temp',short_name:'thetao'}]}}},
    $:id=>elements[id], mergeStorage:(...v)=>v.filter(Boolean).join('+'), clearRunReview(){}});
  vm.runInContext(fs.readFileSync(require('node:path').join(__dirname, '../web/variables.js'), 'utf8'), context);
  vm.runInContext(code,context);
  const controller=context.attachNativeInputPicker(form,{target:true,onChange:e=>changes.push(e)});
  return {context,controller,form,panel,values,facets,listing,changes,mode:form.elements['.dataset-source']};
}
test('native source shares settings and requires an inspected compatible input',async()=>{
 const h=setup();h.mode.value='native';h.mode.handlers.change();
 assert.equal(h.form.elements['.dataset-manual'].disabled,true);assert.equal(h.controller.ready,false);
 await h.panel.elements['.native-load'].handlers.click();
 assert.equal(h.controller.ready,true);assert.equal(h.controller.selection().target,'d/temp');
 assert.equal(h.controller.selection().settings.config_dir,'/run/config');
 h.values.config_dir='/other/config';assert.equal(h.controller.ready,false);
 assert.throws(()=>h.controller.selection(),/current data settings/);
});
test('switching back to manual discards a late native response',async()=>{
 const h=setup();let finish;h.context.post=()=>new Promise(resolve=>finish=resolve);
 h.mode.value='native';h.mode.handlers.change();const pending=h.panel.elements['.native-load'].handlers.click();
 h.mode.value='published';h.mode.handlers.change();finish(h.listing);await pending;
 assert.equal(h.form.elements['.dataset-manual'].disabled,false);
 assert.equal(h.panel.hidden,true);assert.equal(h.controller.ready,false);
 assert.equal(h.changes.at(-1),null);
});
test('changing settings while discovery runs invalidates its response',async()=>{
 const h=setup();let finish;h.context.post=()=>new Promise(resolve=>finish=resolve);
 h.mode.value='native';h.mode.handlers.change();const pending=h.panel.elements['.native-load'].handlers.click();
 h.values.config_dir='/new/config';h.context.refreshNativeInputSettings();finish(h.listing);await pending;
 assert.equal(h.controller.ready,false);assert.equal(h.panel.elements['.native-choices'].hidden,true);
});
test('new recipe serializes the exact native identity and refuses a mismatched variable',()=>{
 const h=setup();const form={data:{title:'Ocean',variable:'thetao',mip:'Omon'}};
 const picker={active:true,selection:()=>({entry:{facets:h.facets}})};
 const value=h.context.nativeRecipeValues(form,picker);
 assert.equal(value.dataset,'ACCESS-CM3');assert.equal(value.exp,'PD-control');
 assert.equal(value.version,'section');assert.equal(value.timerange,'1986/2005');assert.equal(value.frequency,'mon');
 form.data.variable='so';assert.throws(()=>h.context.nativeRecipeValues(form,picker),/must match/);
 picker.active=false;assert.equal(h.context.nativeRecipeValues(form,picker).dataset,undefined);
});

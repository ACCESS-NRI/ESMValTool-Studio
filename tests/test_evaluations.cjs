const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname,'../web/evaluations.js'),'utf8');
const app = fs.readFileSync(path.join(__dirname,'../web/app.js'),'utf8');
function setup() {
  const elements = new Map();
  const $ = id => {
    if (!elements.has(id)) elements.set(id,{id, value:'',checked:false,hidden:false,disabled:false,textContent:'',innerHTML:'',
      classList:{toggle(){}},focus(){},setAttribute(){},removeAttribute(){},reportValidity:()=>true, handlers:{},
      addEventListener(name,callback){this.handlers[name]=callback;}});
    return elements.get(id);
  };
  const state = {runAccess:true,monitorUser:'sample',library:[{path:'a.yml'},{path:'copy/a.yml'},{path:'b.yml'}]};
  const calls=[];
  const context = vm.createContext({state,$,window:{confirm:()=>true},document:{hidden:false},setInterval(){},setTimeout(){},
    escapeHtml:value=>String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('"','&quot;'),
    realmLabel:String, URLSearchParams, clearGalleryFigures(){}, observeGalleryFigures(){}, recordNavigation(){},
    canReplaceRecipe:()=>true, runTabs:['runs','results','logs'],
    setTab:(tab,view='editor')=>{state.editorTab=tab;state.view=view;},
    setRecipe:(yaml,name,dirty,info,isNew,path)=>{Object.assign(state,{yaml,name,dirty,libraryPath:path,libraryInfo:info});state.recipeVersion=(state.recipeVersion||0)+1;},
    uniqueLibraryRecipes:items=>items.filter(item=>!item.path.startsWith('copy/')),
    resourceSummary:()=>'',renderBatch(){},renderMonitor(){},toast(){},
    settings:()=>({project:'ab12'}),batchItemSettings:()=>({project:'ab12'}),reviewSignature:()=> 'reviewed',
    setBatchBusy:busy=>{state.batchBusy=busy;},clearRunReview:()=>{state.reviewSignature=null;},
    post:async(url,body)=>{calls.push({url,body});throw Error('Unexpected request');},api:async()=>{throw Error('Unexpected request');},
  });
  vm.runInContext(app.slice(app.indexOf('function isRecipeView()'),app.indexOf('function setView(name)')),context);
  vm.runInContext(app.slice(app.indexOf('function recipeCardMarkup('),app.indexOf('function renderRecipeGallery(')),context);
  vm.runInContext(app.slice(app.indexOf('function preflightDetails('),app.indexOf('function renderBatch(')),context);
  vm.runInContext(source,context);
  vm.runInContext(app.slice(app.indexOf('function restoreEvaluationWorkDir()'),app.indexOf('function openMonitorBatch(')),context);
  return {state,$,context,calls,ev:vm.runInContext('evaluationState',context)};
}

test('release preset includes copied paths, ordinary selection hides copies',()=>{
  const h=setup();h.context.newEvaluation(true);
  assert.deepEqual([...h.ev.selected],['a.yml','copy/a.yml','b.yml']);
  assert.equal(h.$('evaluationIncludeCopies').checked,true);
  h.state.evaluationDirty=false;h.context.newEvaluation();
  assert.deepEqual(Array.from(h.context.evaluationChoices(),item=>item.path),['a.yml','b.yml']);
});

test('block duplication retains inputs while clearing original run history',()=>{
  const h=setup();h.context.selectEvaluation({id:'old',name:'Ocean',recipe_paths:['a.yml'],dataset_yaml:'dataset: X\nproject: CMIP6',output_dir:'/g/data/ab12/tests',visibility:'shared',shared_group:'ab12'});
  h.ev.run={id:'old-run'}; const version=h.ev.version;
  h.$('evaluationDuplicate').handlers.click();
  assert.equal(h.ev.id,null);assert.equal(h.ev.run,null);assert.ok(h.ev.version>version);
  assert.equal(h.$('evaluationName').value,'Ocean (copy)');
  assert.equal(h.context.evaluationDefinition().dataset_yaml,'dataset: X\nproject: CMIP6');
  assert.equal(h.context.evaluationDefinition().shared_group,'ab12');
});

test('preflight preserves blocked rows and queues the saved run only on a second action',async()=>{
  const h=setup();const items=[{index:0,path:'a.yml',phase:'pending',status:'not_run'},{index:1,path:'b.yml',phase:'pending',status:'not_run'}];
  const checked={id:'saved-run',block_id:'block',items:[{...items[0],phase:'ready',status:'ready',checks:[]},{...items[1],phase:'blocked',status:'blocked',checks:[]}],counts:{ready:1,blocked:1,not_run:0,checking:0}};
  h.state.runBatch={evaluationBlock:{id:'block'},items:items.map(item=>({...item})),originalWorkDir:'/scratch/ab12/default'};
  h.context.post=async(url,body)=>{h.calls.push({url,body});if(url.endsWith('/runs'))return {id:'saved-run',items};
    if(url.endsWith('/check')) return checked.items[Number(url.split('/').at(-2))];if(url.endsWith('/queue'))return checked;throw Error(url);};
  h.context.api=async()=>checked;
  h.context.setView=()=>{};h.context.evaluationPane=()=>{};h.context.loadEvaluationHistory=async()=>{};
  await h.context.submitEvaluationBatch();
  assert.equal(h.state.runBatch.evaluationRunId,'saved-run');
  assert.equal(h.state.runBatch.items[1].status,'Blocked before submission');
  assert.equal(h.calls.filter(call=>call.url.endsWith('/queue')).length,0);
  assert.equal(h.$('submitButton').textContent,'Queue 1 ready jobs ↗');
  await h.context.submitEvaluationBatch();
  assert.equal(h.calls.filter(call=>call.url.endsWith('/runs')).length,1);
  assert.equal(h.calls.at(-1).url,'/evaluation-runs/saved-run/queue');
  assert.equal(h.$('work_dir').value,'/scratch/ab12/default');
  await h.context.submitEvaluationBatch();
  assert.equal(h.calls.filter(call=>call.url.endsWith('/queue')).length,1,'closed review cannot queue twice');
});

test('late PBS refresh cannot replace a different selected evaluation',async()=>{
  const h=setup();const old={id:'old',items:[{index:0,job:{},status:'active'}]};h.ev.run=old;
  let finish,started;const requested=new Promise(resolve=>{started=resolve;});
  h.context.api=async()=>old;h.context.post=()=>new Promise(resolve=>{finish=resolve;started();});
  const pending=h.context.refreshEvaluation();await requested;
  h.ev.version++;h.ev.run={id:'new'};finish({...old,items:[]});await pending;
  assert.equal(h.ev.run.id,'new');assert.equal(h.ev.refreshing,false);
});

test('search controls do not mark a saved definition as edited',()=>{
  const h=setup();h.$('evaluationForm').handlers.input({target:{id:'evaluationRecipeSearch'}});
  assert.ok(!h.state.evaluationDirty);
  h.$('evaluationForm').handlers.input({target:{id:'evaluationDataset'}});
  assert.equal(h.state.evaluationDirty,true);
});

test('existing-run blocks open history, preserve snapshots and disable new submissions',async()=>{
  const h=setup();let historyLoads=0;h.context.loadEvaluationHistory=async()=>{historyLoads++;};
  h.context.selectEvaluation({id:'archive',name:'OM3 Russell',source_kind:'existing_runs',
    recipe_paths:['russell/figure_2.yml','russell/figure_4.yml'],output_dir:'/scratch/ab12/runs'});
  assert.equal(historyLoads,1);
  assert.equal(h.$('evaluationForm').hidden,true);
  assert.equal(h.$('evaluationRunAgain').hidden,true);
  assert.equal(h.$('evaluationSave').disabled,true);
  assert.equal(h.$('evaluationDuplicate').disabled,true);
  assert.equal(h.$('evaluationPreview').disabled,true);
  assert.deepEqual(Array.from(h.context.evaluationChoices(),item=>item.title),['Saved submitted recipe','Saved submitted recipe']);
  await h.context.openEvaluationReview();await h.context.saveEvaluation();
  assert.equal(h.calls.length,0);
  h.context.newEvaluation();
  assert.equal(h.$('evaluationSave').disabled,false);
  assert.equal(h.$('evaluationRunAgain').hidden,false);
  assert.deepEqual(Array.from(h.context.evaluationChoices(),item=>item.path),['a.yml','b.yml']);
});

test('saved blocks show a searchable gallery without changing their selection',()=>{
  const h=setup();h.context.selectEvaluation({id:'block',name:'Ocean',recipe_paths:['a.yml','missing.yml']});
  assert.equal(h.ev.pane,'gallery');assert.equal(h.$('evaluationGalleryPanel').hidden,false);
  assert.match(h.$('evaluationRecipeGallery').innerHTML,/data-path="missing.yml"/);
  h.$('evaluationGallerySearch').value='missing';h.context.renderEvaluationGallery();
  assert.doesNotMatch(h.$('evaluationRecipeGallery').innerHTML,/data-path="a.yml"/);
  assert.deepEqual([...h.ev.selected],['a.yml','missing.yml']);assert.equal(h.state.evaluationDirty,false);
});

test('opening a definition includes the block dataset and keeps unsaved block edits',async()=>{
  const h=setup();h.context.selectEvaluation({name:'Draft',recipe_paths:['a.yml'],dataset_yaml:'dataset: New\nproject: CMIP6'});
  h.state.evaluationDirty=true;
  h.context.post=async(url,body)=>{h.calls.push({url,body});return {yaml:'prepared',original_yaml:'library',library_info:{title:'A'}};};
  assert.equal(await h.context.openEvaluationRecipe('a.yml'),true);
  assert.equal(h.calls[0].body.dataset_yaml,'dataset: New\nproject: CMIP6');
  assert.equal(h.state.yaml,'prepared');assert.equal(h.state.recipeBaseline,'library');
  assert.equal(h.state.editorTab,'about');
  assert.equal(h.state.libraryPath,'a.yml');assert.equal(h.state.evaluationRecipe.blockName,'Draft');
  assert.equal(h.state.evaluationDirty,true);assert.deepEqual([...h.ev.selected],['a.yml']);
});

test('historical cards open their exact snapshot and compare with the previous run',async()=>{
  const h=setup();h.ev.id='block';h.ev.run={items:[{path:'gone.yml'}]};
  const newer={id:'new',index:0,prepared_sha256:'abc',created_at:'2026-02-01',status:'passed'};
  const older={...newer,id:'old',created_at:'2026-01-01'};
  h.context.api=async url=>{h.calls.push({url});if(url.includes('recipe-history'))return {runs:[newer,older]};if(url==='/evaluation-runs/new/items/0/recipe')return {yaml:'saved snapshot'};throw Error(url);};
  assert.equal(await h.context.openEvaluationRecipe('gone.yml',newer,'yaml'),true);
  assert.equal(h.state.yaml,'saved snapshot');assert.equal(h.state.editorTab,'yaml');
  assert.equal(h.$('recipeComparison').value,'old:0');assert.equal(h.state.evaluationRecipe.snapshot.id,'new');
  assert.ok(h.calls.every(call=>!call.url.startsWith('/recipes/')));
});

test('switching recipes within a historical version keeps the same evaluation run',async()=>{
  const h=setup();const context={blockId:'block',path:'a.yml',paths:['a.yml','b.yml'],sourceKind:'library',snapshot:{id:'old',index:0}};
  h.context.api=async url=>{h.calls.push({url});if(url.includes('recipe-history'))return {runs:[{id:'new',index:1,prepared_sha256:'abc'},{id:'old',index:1,prepared_sha256:'def'}]};return {yaml:'older B'};};
  assert.equal(await h.context.openEvaluationRecipe('b.yml',null,'pipeline',context),true);
  assert.equal(h.calls.at(-1).url,'/evaluation-runs/old/items/1/recipe');
  assert.equal(h.state.evaluationRecipe.snapshot.id,'old');
});

test('missing historical snapshots do not silently switch recipes to the current definition',async()=>{
  const h=setup();h.state.yaml='keep';
  h.context.api=async()=>({runs:[]});
  const context={blockId:'block',path:'a.yml',paths:['a.yml','b.yml'],snapshot:{id:'old',index:0}};
  assert.equal(await h.context.openEvaluationRecipe('b.yml',null,'pipeline',context),false);
  assert.equal(h.state.yaml,'keep');
});

test('late recipe responses and refused draft replacement leave the editor untouched',async()=>{
  const h=setup();h.state.yaml='keep';let finish;
  h.context.post=()=>new Promise(resolve=>{finish=resolve;});
  const pending=h.context.openEvaluationRecipe('a.yml');
  h.ev.version++;finish({yaml:'late'});assert.equal(await pending,false);assert.equal(h.state.yaml,'keep');
  h.context.canReplaceRecipe=()=>false;assert.equal(await h.context.openEvaluationRecipe('b.yml'),false);
  assert.equal(h.state.yaml,'keep');
});

test('changes compare with a selected snapshot and escape YAML content',async()=>{
  const h=setup();h.state.yaml='new';h.state.recipeBaseline='baseline';
  h.state.evaluationRecipe={history:[{id:'old',index:2}]};h.$('recipeComparison').value='old:2';
  h.context.api=async url=>{assert.equal(url,'/evaluation-runs/old/items/2/recipe');return {yaml:'old'};};
  h.context.post=async(url,body)=>{assert.equal(url,'/recipe-diff');assert.equal(body.original,'old');assert.equal(body.yaml,'new');return {diff:'+<script>bad</script>\n-old\n'};};
  await h.context.renderRecipeChanges();
  assert.match(h.$('recipeChanges').innerHTML,/diff-added/);assert.doesNotMatch(h.$('recipeChanges').innerHTML,/<script>/);
});

test('results open the chosen run inside the recipe workspace',async()=>{
  const h=setup();h.ev.run={id:'run',created_at:'2026-01-01',items:[{path:'a.yml',index:3,prepared_sha256:'hash',job:{id:'job'}}]};
  let opened;h.context.openEvaluationRecipe=async(...args)=>{opened=args;};
  await h.context.openEvaluationResult({target:{closest:selector=>selector==='[data-evaluation-job]'?{dataset:{evaluationJob:'job',destination:'results'}}:null}});
  assert.equal(opened[0],'a.yml');assert.equal(opened[1].id,'run');assert.equal(opened[1].index,3);assert.equal(opened[2],'results');
});

for (const destination of ['results', 'logs']) test(`diagnostic-only runs open ${destination} without requiring a YAML snapshot`,async()=>{
  const h=setup();const job={id:'legacy-job',recipe_path:null};
  h.ev.run={id:'run',items:[{path:'diagnostic_only/metrics',index:0,job}]};
  h.context.canReplaceRecipe=()=>{throw Error('Must preserve editor draft');};
  let selected;h.context.selectJob=async(...args)=>{selected=args;};
  await h.context.openEvaluationResult({target:{closest:selector=>selector==='[data-evaluation-job]'?{dataset:{evaluationJob:job.id,destination}}:null}});
  assert.equal(h.state.view,'recipe-results');assert.equal(h.state.editorTab,destination);
  assert.equal(selected[0],job.id);assert.equal(selected[1],job);
});

test('an imported recipe card without YAML opens its saved results',async()=>{
  const h=setup();const job={id:'legacy-job',recipe_path:null};
  h.context.api=async url=>{assert.match(url,/recipe-history/);return {runs:[{job}]};};
  h.context.setView=view=>{h.state.view=view;};
  let selected;h.context.selectJob=async id=>{selected=id;};
  const previous={blockId:'block',path:'diagnostic_only/metrics',paths:['diagnostic_only/metrics'],sourceKind:'existing_runs'};
  assert.equal(await h.context.openEvaluationRecipe(previous.path,null,'pipeline',previous),true);
  assert.equal(h.state.view,'recipe-results');assert.equal(h.state.editorTab,'results');assert.equal(selected,job.id);
});

test('clicking a diagnostic-only run figure opens that run’s results',async()=>{
  const h=setup();const job={id:'legacy-job',recipe_path:null};
  h.ev.run={id:'run',items:[{path:'diagnostic_only/metrics',index:0,job}]};
  h.context.setView=view=>{h.state.view=view;};
  let selected;h.context.selectJob=async id=>{selected=id;};
  await h.context.openEvaluationResult({target:{closest:selector=>selector==='[data-path]'?{dataset:{path:'diagnostic_only/metrics'}}:null}});
  assert.equal(h.state.view,'recipe-results');assert.equal(h.state.editorTab,'results');assert.equal(selected,job.id);
});

test('opening Results selects the newest submitted run of that recipe',async()=>{
  const h=setup();h.ev.id='block';h.ev.selected=new Set(['a.yml','b.yml']);
  const newest={id:'new',index:0,prepared_sha256:'hash',job:{id:'new-job'},created_at:'2026-02-01'};
  h.context.api=async url=>url.includes('recipe-history')?{runs:[newest,{id:'old',index:0,job:{id:'old-job'}}]}:{yaml:'newest snapshot'};
  let selected;h.context.selectJob=async id=>{selected=id;};
  assert.equal(await h.context.openEvaluationRecipe('a.yml',null,'results'),true);
  assert.equal(h.state.editorTab,'results');assert.equal(selected,'new-job');
  assert.equal(h.state.yaml,'newest snapshot');
  assert.deepEqual([...h.state.evaluationRecipe.paths],['a.yml','b.yml']);
});

test('block sidebar includes only its exact paths, even when absent from the library',()=>{
  const h=setup();h.state.view='editor';
  h.state.evaluationRecipe={blockId:'block',blockName:'Ocean',path:'missing.yml',paths:['b.yml','missing.yml'],history:[]};
  h.context.renderEvaluationRecipeContext();
  assert.match(h.$('blockRecipeList').innerHTML,/data-block-recipe="missing.yml" aria-current="page"/);
  assert.doesNotMatch(h.$('blockRecipeList').innerHTML,/data-block-recipe="a.yml"/);
  assert.equal(h.$('evaluationRecipeBack').textContent,'← Back to Ocean');
  h.$('blockRecipeSearch').value='missing';h.context.renderEvaluationSidebar();
  assert.equal(h.$('blockRecipeCount').textContent,'1 / 2');
  assert.doesNotMatch(h.$('blockRecipeList').innerHTML,/data-block-recipe="b.yml"/);
});

test('sidebar recipe selection opens that recipe’s latest run and retains the block',()=>{
  const h=setup();h.state.view='editor';
  h.state.evaluationRecipe={blockId:'block',path:'a.yml',paths:['a.yml','b.yml'],snapshot:{id:'old'}};
  let opened;h.context.openEvaluationRecipe=(...args)=>{opened=args;};
  h.$('blockRecipeList').handlers.click({target:{closest:()=>({dataset:{blockRecipe:'b.yml'}})}});
  assert.equal(opened[0],'b.yml');assert.equal(opened[3].blockId,'block');
  assert.equal(opened[3].snapshot,null);
});

test('opening outputs without a YAML snapshot preserves the current dirty editor',async()=>{
  const h=setup();h.state.yaml='unsaved draft';h.state.dirty=true;
  h.state.evaluationRecipe={path:'previous.yml'};
  h.ev.selected=new Set(['diagnostic_only/metrics','b.yml']);
  h.context.canReplaceRecipe=()=>{throw Error('Results must not replace the draft');};
  h.context.selectJob=async()=>{};
  assert.equal(await h.context.openEvaluationRecipe('diagnostic_only/metrics',{id:'run',index:0,job:{id:'job'}},'results'),true);
  assert.equal(h.state.view,'recipe-results');assert.equal(h.state.yaml,'unsaved draft');assert.equal(h.state.dirty,true);
  assert.equal(h.state.evaluationRecipe.path,'previous.yml');
  assert.deepEqual([...h.state.resultRecipe.paths],['diagnostic_only/metrics','b.yml']);
});

function removalFixture() {
  const h = setup();
  const block = {id:'block',name:'Ocean',description:'',release_label:'',dataset_yaml:'',
    recipe_paths:['a.yml','b.yml'],output_dir:'/scratch/ab12',visibility:'private',shared_group:''};
  h.ev.blocks = [block]; h.context.selectEvaluation(block);
  const run = {id:'run',block_id:block.id,block,created_at:'2026-01-01',total:2,
    counts:{ready:2,passed:0,failed:0,blocked:0,active:0},
    items:block.recipe_paths.map((path,index)=>({path,index,phase:'ready',status:'ready',settings:{},prepared_sha256:'hash'}))};
  h.ev.run = run;
  return {...h, block, run};
}

test('removal controls are available in the block gallery and both run views',()=>{
  const h = removalFixture(); h.context.renderEvaluationRun();
  assert.match(h.$('evaluationRecipeGallery').innerHTML,/data-evaluation-remove-recipe="a.yml"/);
  assert.match(h.$('evaluationResultRows').innerHTML,/data-evaluation-remove-item="1"/);
  assert.match(h.$('evaluationRunGallery').innerHTML,/data-evaluation-remove-item="1"/);
  assert.equal(h.$('evaluationRemoveBlock').hidden,false);
  assert.equal(h.$('evaluationRemoveRun').disabled,false);
  h.run.submission_active = true; h.context.renderEvaluationRemoval();
  assert.equal(h.$('evaluationRemoveRun').disabled,true);
  assert.equal(h.$('evaluationRemoveBlock').disabled,true);
});

test('cancelled removal does not issue requests or change the selection',async()=>{
  const h = removalFixture(); h.context.window.confirm=()=>false;
  h.context.api=async()=>{throw Error('Must not issue a request');};
  await h.context.removeEvaluationBlock();
  await h.context.removeEvaluationRecipe('a.yml');
  await h.context.removeEvaluationRun();
  await h.context.removeEvaluationRun(0);
  assert.equal(h.ev.blocks.length,1); assert.equal(h.ev.run,h.run);
  assert.deepEqual([...h.ev.selected],['a.yml','b.yml']);
});

test('removing a saved block recipe persists only that removal and keeps other draft edits',async()=>{
  const h = removalFixture(); h.$('evaluationName').value='Unsaved name'; h.state.evaluationDirty=true;
  h.context.api=async(url,options)=>{
    assert.equal(url,'/evaluation-blocks/block/recipes?recipe_path=a.yml'); assert.equal(options.method,'DELETE');
    return {...h.block,recipe_paths:['b.yml']};
  };
  await h.context.removeEvaluationRecipe('a.yml');
  assert.deepEqual([...h.ev.selected],['b.yml']);
  assert.equal(h.$('evaluationName').value,'Unsaved name'); assert.equal(h.state.evaluationDirty,true);
  assert.equal(h.ev.blocks[0].name,'Ocean'); assert.equal(h.ev.run,h.run);
  assert.equal(h.ev.removing,false);
});

test('removing the last saved block recipe leaves an empty saved block and disables running',async()=>{
  const h = removalFixture(); h.context.api=async()=>({...h.block,recipe_paths:[]});
  h.ev.selected=new Set(['a.yml']);
  await h.context.removeEvaluationRecipe('a.yml');
  assert.equal(h.ev.selected.size,0); assert.equal(h.state.evaluationDirty,false);
  assert.equal(h.$('evaluationRun').disabled,true); assert.equal(h.$('evaluationRunAgain').disabled,true);
  assert.equal(h.ev.id,'block');
});

test('removing a run recipe updates counts without changing the block or opening the recipe',async()=>{
  const h = removalFixture();
  h.context.api=async(url,options)=>{
    assert.equal(url,'/evaluation-runs/run/items/0'); assert.equal(options.method,'DELETE');
    return {...h.run,total:1,counts:{...h.run.counts,ready:1},items:[h.run.items[1]]};
  };
  h.context.openEvaluationRecipe=()=>{throw Error('Removal must not open the recipe');};
  await h.context.openEvaluationResult({target:{closest:selector=>selector==='[data-evaluation-remove-item]'?{dataset:{evaluationRemoveItem:'0'}}:null}});
  assert.equal(h.ev.run.total,1); assert.equal(h.ev.run.items[0].index,1);
  assert.deepEqual([...h.ev.selected],['a.yml','b.yml']);
  assert.doesNotMatch(h.$('evaluationResultRows').innerHTML,/data-evaluation-remove-item="0"/);
});

test('removing the last run clears the displayed results and retains the block',async()=>{
  const h = removalFixture();
  h.context.api=async(url,options)=>{
    h.calls.push({url,options});
    if (options?.method==='DELETE') return {id:'run'};
    assert.equal(url,'/evaluation-blocks/block/runs'); return {runs:[]};
  };
  await h.context.removeEvaluationRun();
  assert.equal(h.calls[0].url,'/evaluation-runs/run');
  assert.equal(h.ev.run,null); assert.equal(h.ev.id,'block');
  assert.equal(h.$('evaluationRunDetails').hidden,true); assert.equal(h.$('evaluationRemoveRun').hidden,true);
  assert.match(h.$('evaluationHistory').innerHTML,/No evaluation runs yet/);
});

test('removing the last block resets the workspace and failure keeps it intact',async()=>{
  const h = removalFixture();
  h.context.api=async()=>{throw Error('Wait for preflight checks');};
  await h.context.removeEvaluationBlock();
  assert.equal(h.ev.id,'block'); assert.equal(h.ev.run,h.run); assert.equal(h.ev.removing,false);
  assert.match(h.$('evaluationStatus').textContent,/Wait for preflight/);
  h.state.evaluationDirty=true;
  h.context.api=async(url,options)=>{assert.equal(url,'/evaluation-blocks/block'); assert.equal(options.method,'DELETE'); return {};};
  await h.context.removeEvaluationBlock();
  assert.equal(h.ev.id,null); assert.equal(h.ev.run,null); assert.equal(h.ev.blocks.length,0);
  assert.equal(h.state.evaluationDirty,false); assert.equal(h.$('evaluationRemoveBlock').hidden,true);
});

test('a delayed removal cannot replace a different selected run',async()=>{
  const h = removalFixture(); let finish;
  h.context.api=()=>new Promise(resolve=>{finish=resolve;});
  const pending=h.context.removeEvaluationRun(0);
  h.ev.version++; h.ev.run={...h.run,id:'other'};
  finish({...h.run,total:1,items:[h.run.items[1]]}); await pending;
  assert.equal(h.ev.run.id,'other'); assert.equal(h.ev.run.total,2);
});

test('an in-flight refresh cannot restore a removed recipe',async()=>{
  const h = removalFixture(); let finish;
  h.context.api=(url,options)=>options?.method==='DELETE'
    ? Promise.resolve({...h.run,total:1,items:[h.run.items[1]]}) : new Promise(resolve=>{finish=resolve;});
  const refreshing=h.context.refreshEvaluation();
  await h.context.removeEvaluationRun(0);
  finish(h.run); await refreshing;
  assert.equal(h.ev.run.total,1); assert.equal(h.ev.run.items[0].index,1);
});

test('saved campaign sources and settings persist through duplication and preview',async()=>{
  const h=setup();
  h.context.selectEvaluation({id:'cm3',name:'CM3 PD',recipe_paths:['custom.yml'],recipe_sources:{'custom.yml':'saved yaml'},recipe_settings:{'custom.yml':{project:'iq82',config_dir:'/scratch/iq82/config'}},output_dir:'/scratch/iq82/reruns'});
  assert.equal(h.context.evaluationDefinition().recipe_sources['custom.yml'],'saved yaml');
  assert.equal(h.$('evaluationRunAgain').disabled,false);
  h.context.post=async(url,body)=>{h.calls.push({url,body});return {yaml:body.recipe_source};};
  h.context.api=async()=>({runs:[]});
  await h.context.openEvaluationRecipe('custom.yml');
  assert.equal(h.state.yaml,'saved yaml');
  assert.equal(h.calls.at(-1).body.recipe_source,'saved yaml');
  h.$('evaluationDuplicate').handlers.click();
  assert.equal(h.context.evaluationDefinition().recipe_settings['custom.yml'].project,'iq82');
});

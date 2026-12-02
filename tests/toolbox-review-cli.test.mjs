import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp,mkdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('../scripts/toolbox-publish.mjs',import.meta.url));
const stub=fileURLToPath(new URL('./fixtures/toolbox-review-offline.mjs',import.meta.url));
const published=JSON.parse(await readFile(new URL('../data/toolbox.json',import.meta.url),'utf8'));
const collection={...published,tools:published.tools.slice(0,2).map((tool,i)=>({
  ...tool,url:'https://example.com/'+['first','second'][i],source:'example.com'
}))};

for(const mode of ['valid','unknown','empty']){
  test(`Toolbox review command handles ${mode} model output without any network side effects`,async t=>{
    const cwd=await mkdtemp(join(tmpdir(),'toolbox-review-'));
    t.after(()=>rm(cwd,{recursive:true,force:true}));
    await mkdir(join(cwd,'data'));
    const snapshot=JSON.stringify(collection);
    await writeFile(join(cwd,'data/toolbox.json'),snapshot);
    await writeFile(join(cwd,'data/toolbox-candidates.json'),JSON.stringify({
      candidates:[{url:'https://example.com/unavailable',title:'Unavailable tool'}]
    }));
    await writeFile(join(cwd,'data/toolbox-discovery.json'),'{}');

    const output=join(cwd,'github-output');
    const run=spawnSync(process.execPath,['--import',stub,cli],{cwd,encoding:'utf8',timeout:10000,
      env:{OPENAI_API_KEY:'offline-test-only',TOOLBOX_TEST_MODE:mode,GITHUB_OUTPUT:output}});
    assert.ifError(run.error);
    const saved=await readFile(join(cwd,'data/toolbox.json'),'utf8');
    const logPath=join(cwd,'data/toolbox-update-log.json');
    if(mode==='unknown'){
      assert.equal(run.status,1,run.stderr);
      assert.match(run.stderr,/unknown evidence ID/);
      assert.equal(saved,snapshot);
      await assert.rejects(readFile(logPath),{code:'ENOENT'});
      await assert.rejects(readFile(output),{code:'ENOENT'});
      return;
    }
    assert.equal(run.status,0,run.stderr);
    if(mode==='empty'){
      assert.equal(saved,snapshot);
      await assert.rejects(readFile(logPath),{code:'ENOENT'});
      assert.match(await readFile(output,'utf8'),/^changed=false/m);
      return;
    }
    const after=JSON.parse(saved);
    assert.deepEqual(after.tools[0],collection.tools[0]);
    assert.equal(after.tools[1].description,'Now includes keyboard navigation checks.');
    assert.equal(after.tools[1].verdict,collection.tools[1].verdict);
    const {changes,warnings}=JSON.parse(await readFile(logPath,'utf8'));
    assert.equal(changes.length,1);
    assert.equal(changes[0].url,collection.tools[1].url);
    assert.match(changes[0].evidence,/https:\/\/example\.com\/second/);
    assert.deepEqual(warnings,['Could not verify source: Unavailable tool']);
    assert.match(await readFile(output,'utf8'),/^changed=true/m);
  });
}

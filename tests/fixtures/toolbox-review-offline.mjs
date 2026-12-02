import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

// Stub the public-page loader before importing the production CLI.
registerHooks({
  load(url,context,nextLoad){
    if(url.endsWith('/scripts/lib/public-fetch.mjs')){
      return {format:'module',shortCircuit:true,source:`
        export async function fetchPublicText(url){
          if(!['https://example.com/first','https://example.com/second','https://example.com/unavailable'].includes(url))throw new Error('Unexpected fixture URL');
          if(url.endsWith('/unavailable'))throw new Error('Fixture source unavailable');
          return {text:'<p>'+('Verified content for '+url+' describes keyboard navigation checks. ').repeat(10)+'</p>'};
        }`};
    }
    return nextLoad(url,context);
  }
});

globalThis.fetch=async (url,options)=>{
  assert.equal(url,'https://api.openai.com/v1/responses','No outbound request is allowed');
  const body=JSON.parse(options.body);
  const sources=JSON.parse(body.input);
  assert.deepEqual(sources.map(source=>source.url),['https://example.com/first','https://example.com/second']);
  const shape=body.text.format.schema.properties.proposals.items;
  assert.equal(body.text.format.strict,true);
  assert.equal(shape.required.includes('sourceId'),false);
  assert.equal('sourceId' in shape.properties,false);
  const ids=sources.flatMap(source=>source.passages.map(passage=>passage.id));
  assert.equal(new Set(ids).size,ids.length);
  assert.deepEqual(shape.properties.evidenceId.enum,ids);
  const {existing,passages}=sources[1];
  const {title,type,categories,practices,recommendation,access,setup}=existing;
  const proposal={evidenceId:passages[0].id,title,type,categories,practices,
    description:'Now includes keyboard navigation checks.',recommendation,access,setup};
  const mode=process.env.TOOLBOX_TEST_MODE;
  if(mode==='unknown')proposal.evidenceId='s2.p0'; // the unavailable source has no eligible passage
  const proposals=mode==='empty'?[]:[proposal];
  return new Response(JSON.stringify({output_text:JSON.stringify({proposals})}));
};

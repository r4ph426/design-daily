import {canonicalUrl, decodeBase64Url, decodeEntities, extractGmailMessage, htmlToText, itemId} from './crawler.mjs';

const utility = /unsubscribe|unsubscrib|preferences|einstellungen|forward(?:\s+to|\s+this)|weiterleit|subscribe(?:\s+here|\s+now)?$|upgrade(?:\s+to)?|\bsign[ -]?in\b|\blog[ -]?in\b|claim my free|sponsor an issue|submit a|follow @|es war (?:super|schlecht|in ordnung)|update your|manage (?:your|subscription)|view (?:this )?(?:email|in browser)|read in app|^anmelden$|hier anmelden|werbe|share this issue|terms.*privacy|address book|^profile$|^get pro$|^apply to join$|^instagram$|^tiktok$|^linkedin$|^youtube$|^dribbble$|^signup here$/i;
const unsafePath = /(?:unsubscribe|opt[ -]?out|preferences|\/subscribe(?:[/?]|$)|\/login|\/signin|\/settings|\/account|forward-to-friend|forwardtomyfriend|\/t\/[a-z]-u-|\/poll|\/vote|\/survey)/i;
const asset = /\.(?:png|jpe?g|gif|webp|svg|ico|woff2?|ttf|css|js|mp4)(?:$|\?)/i;
const tracker = /(?:^|\.)(?:list-manage\.com|sendgrid\.net|sendibm[\d]*\.com|mailchimp\.com|convertkit-mail\d*\.com|beehiiv\.com)$|^(?:click|links?|elink\w*)\.|^newsletter\.dezeen\.com$|^substack\.com$/i;

export function isNewsletterRedirect(raw) {
  try {const u=new URL(raw);return tracker.test(u.hostname) && /\/redirect|\/ss\/|\/mk\/|\/t\/r-l-|\/track\/|\/click|\/app-link|list-manage/i.test(u.href);}catch{return false;}
}

// Personalized redirect URLs are transient inputs to the bounded public fetcher.
// Only their clean public destinations may enter the inventory or model input.
export function publicArticleUrl(raw) {
  const url=canonicalUrl(raw);if(!url)return '';
  const u=new URL(url);
  if(isNewsletterRedirect(url)||unsafePath.test(u.href)||asset.test(u.pathname))return '';
  if(/^(?:fonts\.googleapis\.com|fonts\.gstatic\.com|mcusercontent\.com|schema\.org|xmlns\.com)$/.test(u.hostname))return '';
  if(u.pathname==='/'||/^\/(?:archive|about|contact|privacy|terms|headers|subscribe|@[^/]+)\/?$/.test(u.pathname))return '';
  for(const key of [...u.searchParams.keys()])if(/token|jwt|email|subscriber|recipient|^_bhlid$|^auth$|^(?:r|j|e|c2id|mc_eid|mkt_tok|shem|sharefoc|rcm|share|user_id|uid|referral.*)$/i.test(key))u.searchParams.delete(key);
  return canonicalUrl(u.href);
}

export function unwrapNewsletterUrl(raw) {
  let url=decodeEntities(raw).trim();
  for(let depth=0;depth<4;depth++){
    let u;try{u=new URL(url);}catch{return '';}
    let target;
    for(const key of ['url','target','redirect_url','destination','redirect','next']){
      const value=u.searchParams.get(key);if(value&&/^https?:\/\//i.test(value)){target=value;break;}
    }
    // Substack's transparent redirect envelope contains a destination, not evidence.
    if(!target&&u.hostname==='substack.com'&&u.pathname.startsWith('/redirect/2/')){
      try{const envelope=JSON.parse(Buffer.from(u.pathname.split('/')[3],'base64url').toString('utf8'));if(typeof envelope.e==='string')target=envelope.e;}catch{}
    }
    if(!target)break;url=target;
  }
  return canonicalUrl(url);
}

export function newsletterBodies(part) {
  if(!part)return [];
  return [...(/^text\/(?:html|plain)$/.test(part.mimeType)&&part.body?.data?[{mimeType:part.mimeType,text:decodeBase64Url(part.body.data)}]:[]),...(part.parts||[]).flatMap(newsletterBodies)];
}

export function extractNewsletterArticles(message) {
  const metadata=extractGmailMessage(message),bodies=newsletterBodies(message.payload);
  const html=bodies.filter(p=>p.mimeType==='text/html').map(p=>p.text).join('\n');
  const plain=bodies.filter(p=>p.mimeType==='text/plain').map(p=>p.text).join('\n');
  const links=[];
  for(const match of html.matchAll(/<a\b[^>]*\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi)){
    const label=htmlToText(match[4]).trim();
    if(utility.test(label))continue;
    links.push({url:match[1]||match[2]||match[3],title:label});
  }
  // Visible URLs only: HTML resource imports and hidden tracking pixels are not articles.
  for(const line of (html?htmlToText(html):plain).split('\n')){
    if(!html&&utility.test(line))continue;
    for(const url of line.match(/https?:\/\/[^\s<>"\])]+/g)||[])links.push({url:url.replace(/[.,;:]+$/,''),title:''});
  }
  if(html)for(const line of plain.split('\n')){
    if(utility.test(line))continue;
    for(const match of line.matchAll(/https?:\/\/[^\s<>"\])]+/g)){
      const url=publicArticleUrl(unwrapNewsletterUrl(match[0].replace(/[.,;:]+$/,'')));
      if(url)links.push({url,title:line.slice(0,match.index).replace(/[(*\[\]#]+/g,'').trim().slice(-240)});
    }
  }
  const seen=new Set(),articles=[];
  for(const link of links){
    const raw=unwrapNewsletterUrl(link.url);
    if(!raw||unsafePath.test(raw)||asset.test(raw))continue;
    const url=isNewsletterRedirect(raw)?raw:publicArticleUrl(raw);
    if(!url||seen.has(url))continue;seen.add(url);
    articles.push({id:itemId({url}),url,title:(link.title||metadata.title).slice(0,240),source:metadata.source,sourceKind:'newsletter inbox',category:'UX',tags:[],publishedAt:null,discoveredAt:metadata.publishedAt,dateKnown:false});
  }
  return articles;
}

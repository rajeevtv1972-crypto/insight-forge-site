/* Insight Forge: progressively enhanced motion and local reading bookmarks.
   No new network requests; site content and navigation work without this script. */
(() => {
  'use strict';
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const icon = name => ({
    bookmark:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 4h12v16l-6-4-6 4z" stroke-linejoin="round"/></svg>',
    top:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 13 6-6 6 6M12 7v13" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    list:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h14v16H5zM9 8h6M9 12h6M9 16h4" stroke-linejoin="round" stroke-linecap="round"/></svg>',
    close:'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" stroke-linecap="round"/></svg>'
  })[name];
  const create = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  function init() {
    const navs = $$('body > nav,body > header > nav');
    const main = $('main') || $('body > .container');
    const storeKey = 'insightForgeBookmarksV1';
    let saved = new Map();
    let persistent = true;
    // Only same-origin canonical article paths may ever appear in the saved list.
    function cleanPath(input) {
      if(typeof input!=='string')return null;
      try {
        const url = new URL(input, location.origin);
        const path = url.pathname.replace(/\.html$/i,'').replace(/\/$/,'');
        return url.origin === location.origin && /^\/[a-z0-9][a-z0-9-]*$/i.test(path) ? path : null;
      } catch { return null; }
    }
    const readSaved = () => {
      if(!persistent)return;
      try {
        const data = JSON.parse(localStorage.getItem(storeKey) || '[]');
        const entries = Array.isArray(data) ? data.slice(0,100) : [];
        saved = new Map(entries.filter(x => x && typeof x.title === 'string' && cleanPath(x.path))
          .map(x => [cleanPath(x.path), x.title.slice(0,220)]));
        persistent = true;
      } catch { persistent = false; }
    };
    const writeSaved = () => {
      try {
        localStorage.setItem(storeKey, JSON.stringify([...saved].map(([path,title]) => ({path,title}))));
        persistent = true;
      } catch { persistent = false; }
    };
    readSaved();
    let dock, saveButton, dialog, list, message, dialogOpener;
    const path = root.dataset.ifLayout === 'article'
      ? cleanPath($('link[rel="canonical"]')?.href || location.href) : null;
    const title = $('h1')?.textContent.trim() || document.title.replace(/\s*\|\s*Insight Forge.*$/i,'');
    const updateSaveButton = () => {
      if (!saveButton) return;
      const active = saved.has(path);
      saveButton.setAttribute('aria-pressed', String(active));
      saveButton.querySelector('span').textContent = active ? 'Saved' : 'Save';
      saveButton.setAttribute('aria-label', active ? 'Remove article from saved stories' : 'Save article to read later');
    };
    function renderSaved() {
      if (!list) return;
      list.replaceChildren();
      message.textContent = persistent ? 'Saved in this browser, on this device.' : 'Browser storage is unavailable. Changes are kept only during this visit.';
      if (!saved.size) {
        list.append(create('li','', 'No saved stories yet. Use Save while reading an article.'));
        return;
      }
      for (const [href,label] of [...saved].reverse()) {
        const row = create('li');
        const link = create('a','',label);
        link.href = href;
        const remove = create('button','','Remove');
        remove.type = 'button';
        remove.setAttribute('aria-label','Remove '+label);
        remove.addEventListener('click',() => {
          readSaved(); saved.delete(href); writeSaved(); updateSaveButton(); renderSaved();
          const next = list.querySelector('button') || dialog.querySelector('.if-saved-close');
          next?.focus();
        });
        row.append(link,remove); list.append(row);
      }
    }
    function openSaved(opener) {
      if (!dialog) {
        dialog = create('dialog','if-saved-dialog');
        dialog.setAttribute('aria-labelledby','if-saved-heading');
        const head = create('div','if-saved-head');
        const heading = create('h2','','Saved stories'); heading.id = 'if-saved-heading';
        const close = create('button','if-saved-close');
        close.type = 'button'; close.innerHTML = icon('close'); close.setAttribute('aria-label','Close saved stories');
        close.addEventListener('click',()=>dialog.close());
        head.append(heading,close);
        message = create('p');
        list = create('ul','if-saved-list');
        dialog.append(head,message,list); document.body.append(dialog);
        dialog.addEventListener('close',()=>dialogOpener?.focus());
        dialog.addEventListener('click',ev=>{
          if (ev.target===dialog) {
            const r=dialog.getBoundingClientRect();
            if(ev.clientX<r.left||ev.clientX>r.right||ev.clientY<r.top||ev.clientY>r.bottom)dialog.close();
          }
        });
      }
      dialogOpener = opener;
      readSaved(); renderSaved();
      if (!dialog.open) dialog.showModal();
    }
    function savedButton() {
      const el = create('button','if-nav-saved');
      el.type='button'; el.innerHTML=icon('bookmark')+'<span>Saved</span>';
      el.setAttribute('aria-label','Open saved stories');
      el.addEventListener('click',()=>openSaved(el));
      return el;
    }

    // Selection-driven tab pill. FLIP (first/last geometry) keeps movement
    // on the pill itself; labels and click targets stay in their normal layout.
    // A short-lived, same-tab handoff lets full-page navigations continue the
    // glide without delaying navigation or storing a browsing history.
    const glideKey = 'insightForgeTabGlideV1';
    const routeKey = input => {
      try {
        const u = new URL(input,location.href);
        if(u.origin!==location.origin)return null;
        const route=u.pathname.replace(/\.html$/i,'').replace(/\/+$/,'');
        return (!route||route==='/index')?'/':route.toLowerCase();
      }catch{return null;}
    };
    let incoming = null;
    try {
      const pending=JSON.parse(sessionStorage.getItem(glideKey)||'null');
      sessionStorage.removeItem(glideKey);
      const age=Date.now()-Number(pending?.at);
      if(pending && typeof pending.from==='string' && pending.to===routeKey(location.href) && age>=0 && age<15000)incoming=pending;
    }catch{}
    function sliding(wrap, selector, activeSelector, isFilter=false) {
      if(!wrap||wrap.querySelector('.if-slide-pill'))return;
      wrap.classList.add('if-slide-wrap');
      const pill=create('span','if-slide-pill');
      pill.setAttribute('aria-hidden','true');
      wrap.appendChild(pill);
      const tabs=()=> $$(selector,wrap);
      function select(){
        if(isFilter)return $(activeSelector,wrap);
        const exact=tabs().find(t=>t.tagName==='A'&&routeKey(t.href)===routeKey(location.href));
        if(exact){
          // Search and FAQ links can be inserted after the HTML was rewritten.
          for(const tab of tabs())if(tab!==exact&&tab.getAttribute('aria-current')==='page')tab.removeAttribute('aria-current');
          exact.setAttribute('aria-current','page');
          return exact;
        }
        return $('a[data-if-section="true"]',wrap)||$(activeSelector,wrap);
      }
      let selected=null, placed=null, running=null, frame=0;
      const relativeRect = node => {
        if(!node?.isConnected||!node.getClientRects().length)return null;
        const a=node.getBoundingClientRect(),b=wrap.getBoundingClientRect();
        if(!a.width||!a.height)return null;
        return {x:a.left-b.left+wrap.scrollLeft-wrap.clientLeft,y:a.top-b.top+wrap.scrollTop-wrap.clientTop,w:a.width,h:a.height};
      };
      const same=(a,b)=>!!a&&!!b&&['x','y','w','h'].every(k=>Math.abs(a[k]-b[k])<.4);
      const translate = rect => 'translate3d('+rect.x+'px,'+rect.y+'px,0)';
      function stop(){
        if(running){running.cancel();running=null;}
        delete pill.dataset.ifGliding;
      }
      function setSelected(target){
        if(selected&&selected!==target)selected.removeAttribute('data-if-pill-selected');
        selected=target;
        if(target)target.dataset.ifPillSelected='true';
        if(isFilter)for(const btn of tabs())btn.setAttribute('aria-pressed',String(btn===target));
      }
      function place(target, animate=false, explicitFrom=null){
        const next=relativeRect(target);
        setSelected(target);
        if(!next){
          stop();placed=null;pill.dataset.visible='false';wrap.removeAttribute('data-ready');return;
        }
        const previous=explicitFrom||(pill.dataset.visible==='true'?relativeRect(pill):null);
        // ResizeObserver fires on the initial observation. Do not cancel a
        // running animation when the destination geometry has not changed.
        if(same(placed,next)&&!explicitFrom){if(reduced.matches)stop();return;}
        stop();
        pill.style.setProperty('--if-pill-x',next.x+'px');
        pill.style.setProperty('--if-pill-y',next.y+'px');
        pill.style.width=next.w+'px';pill.style.height=next.h+'px';
        pill.dataset.visible='true';wrap.dataset.ready='true';placed=next;
        if(!animate||reduced.matches||!previous||same(previous,next)||typeof pill.animate!=='function')return;
        const from=translate(previous)+' scale('+previous.w/next.w+','+previous.h/next.h+')';
        const duration=Math.min(500,Math.max(320,320+Math.hypot(previous.x-next.x,previous.y-next.y)*.22));
        const animation=pill.animate([{transform:from},{transform:translate(next)+' scale(1,1)'}],
          {duration,easing:'cubic-bezier(.2,.78,.22,1)',fill:'none'});
        running=animation;pill.dataset.ifGliding='true';
        animation.finished.then(()=>{
          if(running===animation){running=null;delete pill.dataset.ifGliding;}
        },()=>{});
      }
      function refresh(animate=false){
        if(frame)cancelAnimationFrame(frame);
        frame=requestAnimationFrame(()=>{frame=0;place(isFilter?select():(selected?.isConnected?selected:select()),animate);});
      }
      const current=select();
      // Centre the selected section inside a narrow scrollable navigation bar
      // without changing vertical page scroll.
      if(current&&!isFilter&&wrap.scrollWidth>wrap.clientWidth){
        const a=current.getBoundingClientRect(),b=wrap.getBoundingClientRect();
        if(a.left<b.left||a.right>b.right)wrap.scrollLeft+=a.left-b.left-(wrap.clientWidth-a.width)/2;
      }
      const previousTab=!isFilter&&incoming?tabs().find(t=>t.tagName==='A'&&routeKey(t.href)===incoming.from):null;
      const enterFrom=previousTab&&previousTab!==current?relativeRect(previousTab):null;
      place(current,!!enterFrom,enterFrom);
      if(!isFilter){
        // Hover and focus don't move the selected pill. On activation start
        // the glide immediately, then let the native link navigate normally.
        wrap.addEventListener('click',e=>{
          if(e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
          const link=e.target.closest('a[href]');
          if(!link||!wrap.contains(link)||link.hasAttribute('download')||(link.target&&link.target!=='_self'))return;
          let url;try{url=new URL(link.href);}catch{return;}
          const to=routeKey(link.href),from=selected?.tagName==='A'?routeKey(selected.href):null;
          if(!to||url.hash||to===routeKey(location.href)||!from)return;
          if(!reduced.matches)try{sessionStorage.setItem(glideKey,JSON.stringify({from,to,at:Date.now()}));}catch{}
          place(link,true);
        });
      }else{
        const observer=new MutationObserver(()=>refresh(true));
        tabs().forEach(btn=>observer.observe(btn,{attributes:true,attributeFilter:['class']}));
      }
      if(window.ResizeObserver){
        const size=new ResizeObserver(()=>refresh(false));
        size.observe(wrap);tabs().forEach(t=>size.observe(t));
      }
      window.addEventListener('resize',()=>refresh(false),{passive:true});
      // Restoring a page from the back-forward cache must restore its real tab.
      window.addEventListener('pageshow',e=>{if(e.persisted){stop();placed=null;place(select(),false);}});
      reduced.addEventListener?.('change',()=>{if(reduced.matches)stop();placed=null;place(select(),false);});
    }
    for(const nav of navs){
      const wrap=$('.nav-container',nav)||nav;
      if(typeof HTMLDialogElement!=='undefined'&&typeof HTMLDialogElement.prototype.showModal==='function')wrap.appendChild(savedButton());
      sliding(wrap,'a[href]','a[aria-current="page"],a[data-if-section="true"]');
    }
    $$('.filters').forEach(wrap=>sliding(wrap,'.filter','.filter.active',true));
    // Homepage shortcut links also carry the current navigation selection
    // into their destination; hash links keep their native scroll behavior.
    $('.header-links')?.addEventListener('click',e=>{
      if(reduced.matches||e.defaultPrevented||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
      const link=e.target.closest('a[href]');
      if(!link||link.hasAttribute('download')||(link.target&&link.target!=='_self'))return;
      let u;try{u=new URL(link.href);}catch{return;}
      const fromLink=$('body > nav a[data-if-pill-selected="true"],body > header > nav a[data-if-pill-selected="true"]');
      const from=fromLink?routeKey(fromLink.href):null,to=routeKey(link.href);
      if(!from||!to||u.hash||to===routeKey(location.href))return;
      try{sessionStorage.setItem(glideKey,JSON.stringify({from,to,at:Date.now()}));}catch{}
    });


    if (path && main) {
      const content = $('main > article,main > .story-content,main > .article-content,main > .content') || main;
      dock=create('aside','if-dock');dock.hidden=true;dock.setAttribute('aria-label','Reading toolbar');
      const prog=create('div','if-dock-progress');
      const label=create('div','if-dock-label');
      const name=create('span','','Reading');
      const percent=create('span','','0%');
      label.append(name,percent);
      const track=create('div','if-dock-track');
      track.setAttribute('role','progressbar');track.setAttribute('aria-label','Article reading progress');
      track.setAttribute('aria-valuemin','0');track.setAttribute('aria-valuemax','100');track.setAttribute('aria-valuenow','0');
      const fill=create('div','if-dock-fill');track.append(fill);prog.append(label,track);
      const status=create('span','if-dock-status');status.setAttribute('role','status');
      saveButton=create('button','if-dock-save');saveButton.type='button';
      saveButton.innerHTML=icon('bookmark')+'<span>Save</span>';
      saveButton.addEventListener('click',()=>{
        readSaved();
        if(saved.has(path))saved.delete(path);
        else{
          if(saved.size>=100){status.textContent='Saved stories is full. Remove a story first.';return;}
          saved.set(path,title);
        }
        writeSaved();updateSaveButton();
        status.textContent=saved.has(path)?(persistent?'Article saved.':'Article saved for this visit.'): 'Article removed from saved stories.';
      });
      const top=create('button','if-dock-top');top.type='button';top.innerHTML=icon('top');top.setAttribute('aria-label','Back to top');
      top.addEventListener('click',()=>window.scrollTo({top:0,behavior:reduced.matches?'auto':'smooth'}));
      const library=create('button','if-dock-library');library.type='button';library.innerHTML=icon('list');library.setAttribute('aria-label','Open saved stories');library.title='Saved stories';
      if(typeof HTMLDialogElement!=='undefined'&&typeof HTMLDialogElement.prototype.showModal==='function'){library.addEventListener('click',()=>openSaved(library));dock.append(prog,saveButton,library,top,status);}else dock.append(prog,saveButton,top,status);
      document.body.append(dock);document.body.classList.add('if-has-dock');updateSaveButton();

      // Keep the dock out of the way of ad units and the end-of-article discussion.
      // Do not alter ads, iframes, or their event handlers.
      let frame=0, old=-1;
      const adSelector='ins.adsbygoogle,.google-auto-placed,.adsbygoogle-noablate,iframe[id^="google_ads_iframe"],iframe[src*="googlesyndication"]';
      const endMarker=$('.if-related',content)||$('#disqus_thread',content);
      function update() {
        frame=0;
        const box=content.getBoundingClientRect();
        const end=endMarker?.isConnected?endMarker.getBoundingClientRect().top:box.bottom;
        const height=Math.max(1,end-box.top);
        const value=Math.max(0,Math.min(100,Math.round((innerHeight*.62-box.top)/height*100)));
        if(value!==old){old=value;percent.textContent=value+'%';track.setAttribute('aria-valuenow',String(value));fill.style.transform='scaleX('+(value/100)+')';}
        const reading=box.top<innerHeight-75 && end>110;
        // Compare actual potential dock rectangle, including when it is hidden.
        const railTop=innerHeight-98, railBottom=innerHeight;
        const railWidth=Math.min(560,innerWidth-24);
        const railLeft=(innerWidth-railWidth)/2;
        const nearAd=$$(adSelector).some(ad=>{
          const a=ad.getBoundingClientRect();
          return a.height>0&&a.width>0&&a.top<railBottom&&a.bottom>railTop&&a.left<railLeft+railWidth&&a.right>railLeft;
        });
        const hide=!reading||nearAd;
        if(dock.hidden!==hide)dock.hidden=hide;
      }
      const queue=()=>{if(!frame)frame=requestAnimationFrame(update);};
      window.addEventListener('scroll',queue,{passive:true});
      window.addEventListener('resize',queue,{passive:true});
      document.addEventListener('load',queue,true);
      if(window.ResizeObserver)new ResizeObserver(queue).observe(content);
      const adResize=window.ResizeObserver?new ResizeObserver(queue):null;
      const observeAds=(node,remove=false)=>{
        if(node.nodeType!==1)return false;
        const found=node.matches(adSelector)?[node,...$$(adSelector,node)]:$$(adSelector,node);
        for(const ad of found){if(remove)adResize?.unobserve(ad);else adResize?.observe(ad);}
        return found.length>0;
      };
      $$(adSelector).forEach(ad=>adResize?.observe(ad));
      if(window.MutationObserver)new MutationObserver(records=>{
        let changed=false;
        for(const r of records){
          for(const n of r.removedNodes)if(observeAds(n,true))changed=true;
          for(const n of r.addedNodes)if(observeAds(n))changed=true;
        }
        if(changed)queue();
      }).observe(document.body,{childList:true,subtree:true});
      window.addEventListener('pageshow',()=>{readSaved();updateSaveButton();queue();});
      queue();
    }
    window.addEventListener('storage',e=>{
      if(e.key===storeKey||e.key===null){readSaved();updateSaveButton();if(dialog?.open)renderSaved();}
    });

    // Register cards once, and register replacements when feed/search results arrive.
    // Animations affect only visible cards, never article text, ads or comments.
    if (main && window.IntersectionObserver && window.MutationObserver) {
      const cardSelector='.story-card,.rank-card,.card,.row,.result-card,.if-related-card';
      const imageSelector='img.story-image,img.result-image,img.thumb,img.cover,.hero-media img,.if-related-card img';
      const seen = new WeakSet();
      const revealed = new WeakSet();
      const groupSelector='.card-grid,.category-grid,.article-grid,.grid,.trending-list,.results,.list,.if-related-grid';
      const io=new IntersectionObserver(entries=>{
        for(const {target,isIntersecting} of entries){
          if(target.hasAttribute('data-if-uiverse-card')){
            if(isIntersecting)target.dataset.ifCardNear='true';
            else delete target.dataset.ifCardNear;
          }
          if(!isIntersecting)continue;
          // Keep observing only eligible cards, so long lists blur nearby
          // siblings without affecting hundreds of off-screen articles.
          if(!target.hasAttribute('data-if-uiverse-card'))io.unobserve(target);
          if(target.tagName==='IMG'){
            if(target.complete)continue;
            target.dataset.ifImagePending='true';
            const finish=()=>delete target.dataset.ifImagePending;
            target.addEventListener('load',finish,{once:true});
            target.addEventListener('error',finish,{once:true});
            if(target.complete)finish();
          }else if(!revealed.has(target)) {
            revealed.add(target);
            if(reduced.matches)continue;
            target.dataset.ifReveal='enter';
            target.addEventListener('animationend',()=>delete target.dataset.ifReveal,{once:true});
          }
        }
      },{threshold:.06,rootMargin:'0px 0px 8px 0px'});
      function register(node){
        if(node.nodeType!==1)return;
        const selector=cardSelector+','+imageSelector;
        const nodes=node.matches(selector)?[node,...$$(selector,node)]:$$(selector,node);
        for(const n of nodes){
          if(seen.has(n)||n.closest('#disqus_thread,ins.adsbygoogle,.google-auto-placed'))continue;
          // Cards on a reading page are only related-story cards, not prose.
          if(root.dataset.ifLayout==='article'&&n.tagName!=='IMG'&&!n.closest('.if-related'))continue;
          if(n.matches(cardSelector)&&n.parentElement?.matches(groupSelector)&&
             ['home','category','archive','search','article'].includes(root.dataset.ifLayout)){
            n.dataset.ifUiverseCard='';
            n.parentElement.classList.add('if-uiverse-cards');
          }
          seen.add(n);io.observe(n);
        }
      }
      register(main);
      new MutationObserver(records=>{
        for(const record of records){
          for(const node of record.removedNodes){
            if(node.nodeType!==1)continue;
            if(seen.has(node))io.unobserve(node);
            for(const n of $$(cardSelector+','+imageSelector,node))if(seen.has(n))io.unobserve(n);
          }
          for(const node of record.addedNodes)register(node);
        }
      }).observe(main,{childList:true,subtree:true});
    }
  }
  if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',init,{once:true});else init();
})();

(function(){
  var root=document.getElementById('demo-card')||document.getElementById('demo'); if(!root) return;
  var state={source:'ide', ceiling:256000, masked:false, series:{ctx:true,cache:true,out:true}};
  var DATA={
    ide:{title:'Refactor Auth Middleware', badge:'[IDE]', badgeClass:'ide', ws:'~/projects/api-server', tokens:148200, warm:96.2, lastTurn:'+2.1k', quota:'97%', headroomNote:'Q 5h 97% · Weekly 88%', apiEquiv:'$0.42', saved:'$3.18', turns:24,
      files:['src/auth/middleware.ts','src/auth/session.ts','tests/auth.test.ts'],
      ctx:[42000,58000,74000,88000,102000,118000,132000,148200],
      cache:[88,91,45,94,95,96,95,96.2],
      out:[1200,1800,900,2400,1600,2100,1400,1900],
      notes:['','Warm cache','Likely TTL Expiry · 21m idle','','Compaction overhead avoided','','','Warm cache']},
    cli:{title:'Debug flaky E2E pipeline', badge:'[CLI]', badgeClass:'cli', ws:'~/.gemini/antigravity-cli', tokens:72400, warm:92.0, lastTurn:'+1.4k', quota:'74%', headroomNote:'Quota: 74% (42m)', apiEquiv:'$0.19', saved:'$1.47', turns:14,
      files:['e2e/login.spec.ts','src/utils/wait.ts','ci/runner.yml'],
      ctx:[18000,26000,34000,41000,52000,61000,72400],
      cache:[82,86,90,88,91,93,92],
      out:[900,1400,700,1800,1200,1600,1100],
      notes:['Cold start','','Cache warming','','','Warm cache','']},
    all:{title:'Refactor Auth Middleware', badge:'IDE + CLI', badgeClass:'all', ws:'api-server · antigravity-cli', tokens:148200, warm:95.1, lastTurn:'+2.1k', quota:'97%', headroomNote:'Q 5h 97% · Weekly 88%', apiEquiv:'$0.61', saved:'$4.65', turns:38,
      files:['src/auth/middleware.ts','e2e/login.spec.ts','src/auth/session.ts'],
      ctx:[42000,58000,74000,88000,102000,118000,132000,148200],
      cache:[88,91,45,94,95,96,95,95.1],
      out:[1200,1800,900,2400,1600,2100,1400,1900],
      notes:['','Warm cache','Likely TTL Expiry · 21m idle','','','','Warm cache']},
    breakIdx:{ide:2, all:2}
  };
  // SVG geometry: viewBox 0 0 520 220, plot x 36..504, y 12..190 (baseline), out baseline 190 scaled to bottom 22%
  var W=520,H=220,left=36,right=504,top=14,base=190;
  function x(i,n){ return left + (n===1?0:(i*(right-left)/(n-1))); }
  function yCtx(v,c){ return base - (v/c)*(base-top); }
  function yCache(v){ return base - (v/100)*(base-top); }
  function yOut(v,maxOut){ var h=(base-top)*0.22; return base - (v/maxOut)*h; }
  function pts(arr,fn){ return 'M' + arr.map(function(v,i){return x(i,arr.length).toFixed(1)+' '+fn(v,i).toFixed(1);}).join(' L'); }
  function areaPath(arr,fn){ var n=arr.length; var topPts=arr.map(function(v,i){return x(i,n).toFixed(1)+' '+fn(v,i).toFixed(1);}).join(' L');
    return 'M'+topPts+' L'+x(n-1,n)+' '+base+' L'+left+' '+base+' Z'; }
  function fmtK(v){ return v>=1000 ? (Math.round(v/100)/10).toString().replace(/\.0$/,'')+'k' : ''+v; }
  function render(){
    var d=DATA[state.source]; var ceil=state.ceiling;
    var pct=Math.min(100, d.tokens/ceil*100);
    var head=Math.max(0, ceil-d.tokens);
    var status=document.getElementById('demo-statusline');
    if(status) status.innerHTML='<b class="maskable">'+esc(d.title)+'</b> | '+fmtK(d.tokens)+' ('+pct.toFixed(0)+'%) · '+d.warm.toFixed(1)+'% cache · Q:'+d.quota;
    var el;
    function set(id,val){ el=document.getElementById(id); if(el) el.textContent=val; }
    set('demo-title', d.title);
    var badge=document.getElementById('demo-badge'); if(badge){ badge.textContent=d.badge; badge.className='origin maskable '+d.badgeClass; }
    set('demo-ws', d.ws); set('demo-fillpct', pct.toFixed(1)+'%');
    set('demo-used', (Math.round(d.tokens/100)/10)+'k / '+fmtK(ceil));
    set('demo-headroom', (Math.round(head/100)/10)+'k tokens free');
    set('demo-cache', d.warm.toFixed(1)+'% warm');
    set('demo-lastturn', d.lastTurn);
    set('demo-api', d.apiEquiv); set('demo-saved', d.saved);
    set('demo-quota-note', d.headroomNote);
    var fill=document.getElementById('demo-barfill');
    if(fill){
      fill.style.width=pct.toFixed(1)+'%';
      fill.className='bar-fill'+(pct>=85?' hot':pct>=60?' warn':'');
      if(fill.parentElement && fill.parentElement.getAttribute('role')==='progressbar'){
        fill.parentElement.setAttribute('aria-valuenow', String(Math.round(pct)));
      }
    }
    var files=document.getElementById('demo-files');
    if(files){ files.innerHTML=''; d.files.forEach(function(f){ var li=document.createElement('li'); li.className='maskable'; li.textContent=f; files.appendChild(li); }); }
    // SVG series
    var maxOut=Math.max.apply(null,d.out);
    var gCtx=document.getElementById('series-ctx'), gCache=document.getElementById('series-cache'), gOut=document.getElementById('series-out');
    var pCtx=document.getElementById('path-ctx-area'), lCtx=document.getElementById('path-ctx-line');
    var pCache=document.getElementById('path-cache-area'), lCache=document.getElementById('path-cache-line');
    var lOut=document.getElementById('path-out-line');
    if(pCtx){ pCtx.setAttribute('d',areaPath(d.ctx,function(v){return yCtx(v,ceil);})); lCtx.setAttribute('d',pts(d.ctx,function(v){return yCtx(v,ceil);})); }
    if(pCache){ pCache.setAttribute('d',areaPath(d.cache,function(v){return yCache(v);})); lCache.setAttribute('d',pts(d.cache,function(v){return yCache(v);})); }
    if(lOut){ lOut.setAttribute('d',pts(d.out,function(v){return yOut(v,maxOut);})); }
    if(gCtx) gCtx.style.display=state.series.ctx?'':'none';
    if(gCache) gCache.style.display=state.series.cache?'':'none';
    if(gOut) gOut.style.display=state.series.out?'':'none';
    // Separate marker groups so hiding Ctx or Cache hides its dots too (no floating orphans!)
    var mCtx=document.getElementById('demo-markers-ctx'), mCache=document.getElementById('demo-markers-cache');
    if(mCtx) mCtx.innerHTML='';
    if(mCache) mCache.innerHTML='';
    var breakIdx = (DATA.breakIdx[state.source]!==undefined) ? DATA.breakIdx[state.source] : -1;
    d.ctx.forEach(function(v,i){
      var cx=x(i,d.ctx.length), cy=yCtx(v,ceil);
      var isBreak=i===breakIdx;
      var g=document.createElementNS('http://www.w3.org/2000/svg','g');
      g.setAttribute('class','marker'); g.setAttribute('tabindex','0'); g.setAttribute('role','button');
      g.setAttribute('aria-label','Turn '+(i+1)+': '+fmtK(v)+' context, '+d.cache[i]+'% cache'+(d.notes[i]?', '+d.notes[i]:''));
      g.dataset.idx=i;
      var hit=document.createElementNS('http://www.w3.org/2000/svg','circle');
      hit.setAttribute('cx',cx); hit.setAttribute('cy', isBreak? yCache(d.cache[i]) : cy);
      hit.setAttribute('r','16'); hit.setAttribute('fill','transparent');
      var c=document.createElementNS('http://www.w3.org/2000/svg','circle');
      c.setAttribute('cx',cx); c.setAttribute('cy', isBreak? yCache(d.cache[i]) : cy);
      c.setAttribute('r', isBreak?6:4);
      c.setAttribute('fill', isBreak? 'var(--amber)' : 'var(--accent)');
      if(isBreak){ c.setAttribute('stroke','var(--amber)'); c.setAttribute('stroke-opacity','.45'); c.setAttribute('stroke-width','5'); }
      g.appendChild(hit);
      g.appendChild(c);
      if(isBreak && mCache) mCache.appendChild(g);
      else if(mCtx) mCtx.appendChild(g);
    });
    // ceiling guides label
    set('demo-ceil-label', fmtK(ceil));
    set('demo-axis-ceil', fmtK(ceil)+' ceiling');
  }
  function esc(s){ return s.replace(/&/g,'&amp;').replace(/</g,'&lt;'); }
  // Tooltip
  var tip=document.getElementById('demo-tooltip'); var chartWrap=document.getElementById('demo-chart-wrap');
  var readout=document.getElementById('demo-readout');
  var smallMq=window.matchMedia ? window.matchMedia('(max-width: 639px)') : {matches:false};
  function showTip(idx,anchor){
    var d=DATA[state.source];
    if(readout && smallMq.matches){
      readout.innerHTML='<b>Turn '+(idx+1)+' of '+d.ctx.length+'</b> · '+fmtK(d.ctx[idx])+' context · '+d.cache[idx]+'% cache'+(d.notes[idx]?' · <span class="note">'+esc(d.notes[idx])+'</span>':'');
      if(tip) tip.classList.remove('show');
      return;
    }
    if(!tip) return;
    tip.innerHTML='<b>Turn '+(idx+1)+' of '+d.ctx.length+'</b><br>'+fmtK(d.ctx[idx])+' context · '+d.cache[idx]+'% cache'+(d.notes[idx]?'<br><span class="note">'+esc(d.notes[idx])+'</span>':'');
    tip.classList.add('show');
    if(chartWrap && anchor){
      var wr=chartWrap.getBoundingClientRect(), ar=anchor.getBoundingClientRect();
      var tx=ar.left-wr.left+ar.width/2-85, ty=ar.top-wr.top-78;
      tx=Math.max(4,Math.min(tx, wr.width-178)); ty=Math.max(4,ty);
      tip.style.left=tx+'px'; tip.style.top=ty+'px';
    }
  }
  function hideTip(){ if(tip) tip.classList.remove('show'); }
  document.addEventListener('mouseover',function(e){ var m=e.target.closest?e.target.closest('.marker'):null; if(m&&root.contains(m)) showTip(+m.dataset.idx,m); });
  document.addEventListener('mouseout',function(e){ var m=e.target.closest?e.target.closest('.marker'):null; if(m) hideTip(); });
  document.addEventListener('focusin',function(e){ var m=e.target.closest?e.target.closest('.marker'):null; if(m&&root.contains(m)) showTip(+m.dataset.idx,m); });
  document.addEventListener('focusout',function(e){ var m=e.target.closest?e.target.closest('.marker'):null; if(m) hideTip(); });
  document.addEventListener('click',function(e){
    var m=e.target.closest?e.target.closest('.marker'):null;
    if(m&&root.contains(m)){ showTip(+m.dataset.idx,m); return; }
    if(chartWrap && !chartWrap.contains(e.target)) hideTip();
  });
  // Controls
  function bindSeg(id,key,parse){
    var seg=document.getElementById(id); if(!seg) return;
    seg.querySelectorAll('button').forEach(function(b){
      b.addEventListener('click',function(){
        seg.querySelectorAll('button').forEach(function(x){x.setAttribute('aria-pressed','false');});
        b.setAttribute('aria-pressed','true');
        state[key]=parse?parse(b.dataset.value):b.dataset.value;
        render(); hideTip();
      });
    });
  }
  bindSeg('demo-source','source');
  bindSeg('demo-ceiling','ceiling',function(v){return v==='512k'?512000:256000;});
  var maskBtn=document.getElementById('demo-mask');
  if(maskBtn){ maskBtn.addEventListener('click',function(){
    state.masked=!state.masked;
    maskBtn.setAttribute('aria-pressed', state.masked?'true':'false');
    root.classList.toggle('is-masked', state.masked);
  });}
  document.querySelectorAll('[data-series]').forEach(function(b){
    b.addEventListener('click',function(){
      var k=b.dataset.series; state.series[k]=!state.series[k];
      b.setAttribute('aria-pressed', state.series[k]?'true':'false');
      render();
    });
  });
  render();
})();

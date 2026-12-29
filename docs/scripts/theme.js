(function(){
  var KEY='agyt-site-theme';
  var SUN='<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
  var MOON='<svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/></svg>';
  function apply(t){ document.documentElement.setAttribute('data-theme',t); try{localStorage.setItem(KEY,t);}catch(e){}
    document.querySelectorAll('[data-theme-toggle]').forEach(function(b){
      b.setAttribute('aria-label', t==='light' ? 'Switch to dark mode' : 'Switch to light mode');
      var s=b.querySelector('[data-theme-icon]'); if(s) s.innerHTML = t==='light' ? MOON : SUN;
    });
  }
  function current(){ return document.documentElement.getAttribute('data-theme')==='light' ? 'light':'dark'; }
  document.querySelectorAll('[data-theme-toggle]').forEach(function(b){
    b.addEventListener('click',function(){ apply(current()==='light'?'dark':'light'); });
  });
  // Mobile nav (with Esc, outside-click, and desktop-resize dismissal)
  var mobileMenu=document.querySelector('.mobile-menu');
  var navToggles=document.querySelectorAll('[data-nav-toggle]');
  function closeMenu(){
    if(!mobileMenu) return;
    mobileMenu.classList.remove('open');
    navToggles.forEach(function(b){ b.setAttribute('aria-expanded','false'); b.setAttribute('aria-label','Open menu'); });
  }
  navToggles.forEach(function(btn){
    btn.addEventListener('click',function(){
      if(!mobileMenu) return;
      var open=mobileMenu.classList.toggle('open');
      btn.setAttribute('aria-expanded', open?'true':'false');
      btn.setAttribute('aria-label', open?'Close menu':'Open menu');
    });
  });
  document.querySelectorAll('.mobile-menu a').forEach(function(a){ a.addEventListener('click',closeMenu); });
  document.addEventListener('keydown',function(e){
    if(e.key==='Escape' && mobileMenu && mobileMenu.classList.contains('open')) closeMenu();
  });
  document.addEventListener('click',function(e){
    if(!mobileMenu || !mobileMenu.classList.contains('open')) return;
    if(mobileMenu.contains(e.target)) return;
    var hitToggle=false; navToggles.forEach(function(b){ if(b.contains(e.target)) hitToggle=true; });
    if(!hitToggle) closeMenu();
  });
  if(window.matchMedia){
    var dq=window.matchMedia('(min-width: 1024px)');
    if(dq.addEventListener) dq.addEventListener('change',function(e){ if(e.matches) closeMenu(); });
  }
  // Swap vscode: protocol link to web Marketplace URL on mobile/touch phones
  var isPhone=/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (window.matchMedia && window.matchMedia('(max-width: 767px)').matches);
  if(isPhone){
    document.querySelectorAll('[data-vscode-cta]').forEach(function(a){
      a.setAttribute('href','https://marketplace.visualstudio.com/items?itemName=HarshMann.antigravity-telemetry');
      a.textContent='View on VS Code Marketplace';
    });
  }
  // Send link to desktop (native share sheet with clipboard fallback)
  document.querySelectorAll('[data-share-desktop]').forEach(function(btn){
    btn.addEventListener('click',function(){
      var url=window.location.href.split('#')[0];
      if(navigator.share){
        navigator.share({title:'Antigravity Telemetry',text:'Install Antigravity Telemetry on desktop (VS Code or Antigravity 2.0):',url:url}).catch(function(){});
      } else {
        var orig=btn.innerHTML;
        function done(){ btn.textContent='Link copied!'; setTimeout(function(){ btn.innerHTML=orig; },1600); }
        if(navigator.clipboard && navigator.clipboard.writeText){ navigator.clipboard.writeText(url).then(done,done); }
        else { var ta=document.createElement('textarea'); ta.value=url; ta.style.position='fixed'; ta.style.opacity='0'; document.body.appendChild(ta); ta.select(); try{document.execCommand('copy');}catch(e){} document.body.removeChild(ta); done(); }
      }
    });
  });
  // Copy buttons
  document.querySelectorAll('[data-copy]').forEach(function(btn){
    btn.addEventListener('click',function(){
      var targetId=btn.getAttribute('data-copy');
      var el=document.getElementById(targetId);
      var text=el ? el.innerText.trim() : btn.getAttribute('data-copy-text')||'';
      var announce=document.getElementById('copy-live');
      function done(){
        var orig=btn.textContent; btn.textContent='Copied!'; btn.classList.add('copied');
        if(announce) announce.textContent='Copied to clipboard';
        setTimeout(function(){ btn.textContent=orig; btn.classList.remove('copied'); if(announce) announce.textContent=''; },1600);
      }
      if(navigator.clipboard && navigator.clipboard.writeText){ navigator.clipboard.writeText(text).then(done,function(){ fallback(); }); }
      else fallback();
      function fallback(){ var ta=document.createElement('textarea'); ta.value=text; ta.style.position='fixed'; ta.style.opacity='0';
        document.body.appendChild(ta); ta.select(); try{document.execCommand('copy');}catch(e){} document.body.removeChild(ta); done(); }
    });
  });
  // Sync icon on load
  apply(current());
  // Dashboard & CLI lightbox: native <dialog>, Esc closes by default
  var dlg=document.getElementById('dash-lightbox');
  if(dlg){
    var lbImg=document.getElementById('lightbox-img');
    var lbWebp=document.getElementById('lightbox-webp');
    document.querySelectorAll('[data-lightbox-open]').forEach(function(btn){
      btn.addEventListener('click',function(){
        var customSrc=btn.getAttribute('data-lightbox-src');
        var mode=btn.getAttribute('data-lightbox-mode')||'tall';
        dlg.classList.toggle('is-wide', mode==='wide');
        if(lbImg && lbWebp){
          if(customSrc){
            lbWebp.removeAttribute('srcset');
            lbImg.src=customSrc;
            lbImg.alt=btn.getAttribute('data-lightbox-alt')||'Preview';
            lbImg.removeAttribute('width'); lbImg.removeAttribute('height');
          } else {
            lbWebp.setAttribute('srcset','assets/dashboard-preview.webp');
            lbImg.src='assets/dashboard-preview.png';
            lbImg.alt='Full-size Antigravity Telemetry visual dashboard';
            lbImg.setAttribute('width','1080'); lbImg.setAttribute('height','1500');
          }
        }
        if(typeof dlg.showModal==='function') dlg.showModal();
      });
    });
    var closeBtn=dlg.querySelector('[data-lightbox-close]');
    if(closeBtn) closeBtn.addEventListener('click',function(){ dlg.close(); });
    dlg.addEventListener('click',function(e){ if(e.target===dlg) dlg.close(); });
  }
})();

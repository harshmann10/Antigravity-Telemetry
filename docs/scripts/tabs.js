(function(){
  function initTablist(list){
    var tabs=Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
    function select(tab,focus){
      tabs.forEach(function(t){
        var sel=t===tab;
        t.setAttribute('aria-selected', sel?'true':'false');
        t.tabIndex=sel?0:-1;
        var panel=document.getElementById(t.getAttribute('aria-controls'));
        if(panel) panel.hidden=!sel;
      });
      if(focus) tab.focus();
    }
    tabs.forEach(function(tab,i){
      tab.addEventListener('click',function(){ select(tab,false); });
      tab.addEventListener('keydown',function(e){
        var idx=null;
        if(e.key==='ArrowRight') idx=(i+1)%tabs.length;
        else if(e.key==='ArrowLeft') idx=(i-1+tabs.length)%tabs.length;
        else if(e.key==='Home') idx=0;
        else if(e.key==='End') idx=tabs.length-1;
        if(idx!==null){ e.preventDefault(); select(tabs[idx],true); }
      });
    });
    var active=list.querySelector('[aria-selected="true"]')||tabs[0];
    if(active) select(active,false);
    return {selectById:function(id){ var t=tabs.filter(function(x){return x.id===id;})[0]; if(t) select(t,false); }, tabs:tabs};
  }
  var controllers={};
  document.querySelectorAll('[role="tablist"]').forEach(function(list){
    controllers[list.id]=initTablist(list);
  });
  // Hero "Antigravity 2.0 Sidecar" CTA: jump to install tabs + activate Sidecar tab
  document.querySelectorAll('[data-goto-sidecar]').forEach(function(a){
    a.addEventListener('click',function(){
      var c=controllers['install-tabs-list'];
      if(c) c.selectById('install-tab-sidecar');
    });
  });
  document.querySelectorAll('[data-goto-cli]').forEach(function(a){
    a.addEventListener('click',function(){
      var c=controllers['showcase-tabs-list'];
      if(c) c.selectById('showcase-tab-cli');
    });
  });
  document.querySelectorAll('[data-goto-cli-install]').forEach(function(a){
    a.addEventListener('click',function(){
      var c=controllers['install-tabs-list'];
      if(c) c.selectById('install-tab-cli');
    });
  });
  document.querySelectorAll('[data-goto-vsix]').forEach(function(a){
    a.addEventListener('click',function(){
      var c=controllers['install-tabs-list'];
      if(c) c.selectById('install-tab-vsix');
    });
  });
  // Support ?tab= deep link for showcase and install tabs (e.g. /?tab=cli#showcase)
  var tabParam = new URLSearchParams(location.search).get('tab');
  if(tabParam){
    var sc = controllers['showcase-tabs-list'];
    var ic = controllers['install-tabs-list'];
    if(tabParam==='cli' && sc && location.hash!=='#install-tabs') sc.selectById('showcase-tab-cli');
    else if(tabParam==='cleanup' && sc) sc.selectById('showcase-tab-cleanup');
    else if(tabParam==='dashboard' && sc) sc.selectById('showcase-tab-dashboard');
    else if(tabParam==='sidecar' && ic) ic.selectById('install-tab-sidecar');
    else if(tabParam==='cli' && ic && location.hash==='#install-tabs') ic.selectById('install-tab-cli');
    else if(tabParam==='vsix' && ic) ic.selectById('install-tab-vsix');
  }
})();

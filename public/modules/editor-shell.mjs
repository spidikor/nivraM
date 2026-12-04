const byId=id=>document.getElementById(id);
const inspector=byId('inspector');
const toggle=byId('toggle-inspector');
const canvas=byId('canvas');
const menus=[...document.querySelectorAll('.command-menu')];

function showInspector(visible){
  inspector.hidden=!visible;
  toggle.setAttribute('aria-expanded',String(visible));
}
function reveal(panel,target=panel){
  showInspector(true);
  if(!target.matches('button,input,summary'))target.tabIndex=-1;
  target.focus({preventScroll:true});
  panel.scrollIntoView({block:'nearest'});
}
toggle.addEventListener('click',()=>{
  showInspector(inspector.hidden);
  if(!inspector.hidden&&matchMedia('(max-width: 800px)').matches)inspector.scrollIntoView();
});
document.querySelector('a[href="#inspector"]').addEventListener('click',()=>showInspector(true));
document.querySelector('a[href="#keyboard-summary"]').addEventListener('click',()=>showInspector(true));
byId('drawing-view').addEventListener('click',()=>canvas.focus());
byId('inspect-atom').addEventListener('click',()=>{
  const charge=byId('atom-charge');
  if(charge.disabled){
    document.querySelector('[data-tool="select"]').click();
    reveal(inspector.querySelector('.atom-panel'));
    canvas.focus();
  }else reveal(inspector.querySelector('.atom-panel'),charge);
});
for(const button of document.querySelectorAll('[data-panel]')){
  button.addEventListener('click',()=>{
    const panel=inspector.querySelector('.'+button.dataset.panel);
    if(button.dataset.panel==='keyboard-panel'){
      byId('keyboard-editor').open=true;
      reveal(panel,byId('keyboard-summary'));
    }else reveal(panel);
  });
}

// Native disclosures keep Tab and Shift+Tab in document order. Close before
// dispatching actions so modal dialogs can return focus to a visible trigger.
for(const menu of menus){
  const summary=menu.querySelector('summary');
  menu.addEventListener('toggle',()=>{
    if(menu.open)for(const other of menus)if(other!==menu)other.open=false;
  });
  menu.addEventListener('click',event=>{
    if(event.target.closest('button')){menu.open=false;summary.focus();}
  },true);
  menu.addEventListener('focusout',event=>{
    if(!menu.contains(event.relatedTarget))menu.open=false;
  });
  menu.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&menu.open){
      event.preventDefault();menu.open=false;summary.focus();
    }
  });
}
document.addEventListener('pointerdown',event=>{
  for(const menu of menus)if(!menu.contains(event.target))menu.open=false;
});

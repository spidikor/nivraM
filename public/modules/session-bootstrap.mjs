/** Install the native launch credential before application modules evaluate. */
const SESSION_FRAGMENT=/^#nivram-session=([A-Za-z0-9_-]{43})$/;

export function installSessionBootstrap({location,document,history}){
  const match=SESSION_FRAGMENT.exec(location.hash);
  const meta=document.querySelector('meta[name="nivram-token"]');
  if(!match||!meta)return false;
  meta.content=match[1];
  history.replaceState(null,'',location.pathname+location.search);
  return true;
}

if(typeof window!=='undefined')installSessionBootstrap(window);

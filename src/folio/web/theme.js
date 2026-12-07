(() => {
  const media=matchMedia("(prefers-color-scheme: dark)");
  const storageKey="folio.theme";
  function apply(value){
    const theme=value==="dark"?"dark":"light";
    document.documentElement.dataset.theme=theme;
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content",theme==="dark"?"#000000":"#ffffff");
    const control=document.getElementById("theme");
    if(control){control.setAttribute("aria-pressed",String(theme==="dark"));control.textContent=theme==="dark"?"☀  Light":"☾  Dark";control.setAttribute("aria-label",theme==="dark"?"Switch to light theme":"Switch to dark theme");}
  }
  function saved(){try{return localStorage.getItem(storageKey);}catch{return null;}}
  const refresh=()=>apply(saved()||(media.matches?"dark":"light"));
  refresh();media.addEventListener("change",refresh);
  document.addEventListener("DOMContentLoaded",()=>{
    refresh();
    const dialog = document.getElementById("reader");
    const outside = event => {
      const rect = dialog.getBoundingClientRect();
      return event.target === dialog && (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom);
    };
    let startedOutside = false;
    dialog.addEventListener("pointerdown", event => { startedOutside = outside(event); });
    dialog.addEventListener("click", event => { if (startedOutside && outside(event)) dialog.close(); startedOutside = false; });
    document.getElementById("theme").onclick=()=>{
      const value=document.documentElement.dataset.theme==="dark"?"light":"dark";
      try{localStorage.setItem(storageKey,value);}catch{}apply(value);
    };
  });
})();

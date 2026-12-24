// Colab's file downloader uses the Google Symbols "cancel" icon at 26 px.
const cancelIconStyle=`
  .cfz-cancel-icon{--md-icon-size:26px;width:26px;height:26px;pointer-events:none}
  .cfz-cancel-icon:not(:defined){display:grid;place-items:center;font-size:0}
  .cfz-cancel-icon:not(:defined)::before{content:'⊗';font:24px/1 sans-serif}
`;
function createCancelIcon(){
  const icon=document.createElement('md-icon');
  icon.className='cfz-cancel-icon';icon.textContent='cancel';icon.setAttribute('aria-hidden','true');
  return icon;
}

function createProgress(label,onCancel,cancelOnToolbarHover=true){
  const element=document.createElement('span');element.dataset.cfzProgress='';
  const hover=':hover:not([data-wait-hover])';

  const shadow=element.attachShadow({mode:'open'});
  const style=document.createElement('style');style.textContent=`
    ${cancelIconStyle}
    :host{position:relative;display:inline-flex;width:20px;height:20px;flex:0 0 20px;vertical-align:middle}
    :host([data-countdown]){width:28px;height:28px;flex-basis:28px;align-self:center}
    .seconds{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none;color:var(--colab-primary-text-color,inherit);font:500 12px/1 "Google Sans",Roboto,sans-serif;font-variant-numeric:tabular-nums}
    :host([data-countdown]${hover}) .seconds,:host(:focus-within) .seconds{visibility:hidden}
    :host([data-countdown]${hover}) svg,:host([data-countdown]:focus-within) svg{visibility:hidden}
    button{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);width:26px;height:26px;display:grid;place-items:center;padding:0;border:0;border-radius:50%;background:transparent;color:var(--colab-primary-text-color,inherit);cursor:pointer;opacity:0;pointer-events:none}
    :host(${hover}) button,:host-context(.file-title-row:hover) button,${cancelOnToolbarHover?':host-context(.file-tree-buttons:hover) button,':''}:host-context([data-cfz-content-shortcut]:hover) button,:host-context(.status-row:hover) button,button:focus-visible{opacity:1;pointer-events:auto}
    button:focus-visible{outline:2px solid var(--colab-primary-color,#1a73e8);outline-offset:1px}
    @media(hover:none){:host(:not([data-countdown])) button{opacity:1;pointer-events:auto}:host([data-countdown]) button{pointer-events:auto}}
    button[hidden]{display:none}
    svg{color:var(--colab-primary-color,#1a73e8);display:block;width:100%;height:100%;overflow:visible;transform:rotate(-90deg)}
    circle{fill:none;stroke:currentColor;stroke-width:2;transform-origin:center}
    .track{opacity:.18}.arc{stroke-linecap:round;stroke-dasharray:100;transition:stroke-dashoffset .18s linear}
    :host([data-indeterminate]) svg{animation:cfz-rotate 1.4s linear infinite}
    :host([data-indeterminate]) .track{opacity:0}
    :host([data-indeterminate]) .arc{animation:cfz-sweep 1.4s ease-in-out infinite;transition:none}
    @keyframes cfz-rotate{to{transform:rotate(270deg)}}
    @keyframes cfz-sweep{0%{stroke-dasharray:8 100;stroke-dashoffset:0}50%{stroke-dasharray:72 100;stroke-dashoffset:-20}100%{stroke-dasharray:8 100;stroke-dashoffset:-100}}
    @media(prefers-reduced-motion:reduce){svg,.arc{animation:none!important}.arc{transition:none}:host([data-indeterminate]) .arc{stroke-dasharray:65 100}}
  `;
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');svg.setAttribute('viewBox','0 0 20 20');svg.setAttribute('role','progressbar');svg.setAttribute('aria-valuemin','0');svg.setAttribute('aria-valuemax','100');
  for(const name of ['track','arc']){
    const circle=document.createElementNS(svg.namespaceURI,'circle');
    for(const [key,value] of Object.entries({class:name,cx:'10',cy:'10',r:'8',pathLength:'100'}))circle.setAttribute(key,value);
    svg.append(circle);
  }
  shadow.append(style,svg);
  const button=document.createElement('button');
  if(onCancel){
    button.type='button';button.append(createCancelIcon());
    for(const type of ['pointerdown','mousedown','pointerup','mouseup','dblclick','keydown','keyup']){
      button.addEventListener(type,event=>{
        event.stopPropagation();
        // Keep the row stationary between pointer press and release in Colab.
        if(type==='mousedown'&&event.button===0)event.preventDefault();
      });
    }
    button.addEventListener('click',event=>{
      event.preventDefault();event.stopPropagation();
      if(event.isTrusted&&!button.hidden)onCancel();
    });
    shadow.append(button);
  }
  const arc=svg.lastElementChild;
  let seconds;
  const update=(label,fraction=null,cancellable=true,cancelLabel='Cancel action',remaining=null)=>{
    if(remaining!==null){
      if(!seconds){
        seconds=document.createElement('span');seconds.className='seconds';
        seconds.setAttribute('aria-hidden','true');shadow.append(seconds);
        element.setAttribute('data-countdown','');
      }
      if(seconds.textContent!==String(remaining))seconds.textContent=String(remaining);
    }else if(seconds){
      seconds.remove();seconds=null;element.removeAttribute('data-countdown');
    }
    if(onCancel){button.title=cancelLabel;button.setAttribute('aria-label',cancelLabel);}
    button.hidden=!cancellable;
    const known=typeof fraction==='number'&&Number.isFinite(fraction);
    const percent=known?Math.round(Math.min(1,Math.max(0,fraction))*100):null;
    svg.setAttribute('aria-label',label);svg.setAttribute('aria-valuetext',label);
    element.toggleAttribute('data-indeterminate',!known);
    if(known){svg.setAttribute('aria-valuenow',String(percent));arc.style.strokeDashoffset=String(100-percent);}
    else{svg.removeAttribute('aria-valuenow');arc.style.removeProperty('stroke-dashoffset');}
  };
  update(label);return {element,update};
}

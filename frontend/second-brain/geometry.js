"use strict";
// Responsive actual OCR rectangles over the decoded, immutable original image.
window.SB_GEOMETRY=(()=>{
 const ns="http://www.w3.org/2000/svg";
 const node=(tag,text)=>{const e=document.createElement(tag);if(text!==undefined)e.textContent=text;return e};
 const svgNode=(tag,attrs={})=>{const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,String(v));return e};
 const labels={block:"Block",paragraph:"Absatz",line:"Zeile",word:"Wort",zone:"Zone (benutzerdefiniert)"};
 const band=c=>c==null?"none":c>=85?"high":c>=60?"medium":"low";
 const score=c=>c==null?"keine Confidence":c.toFixed(1)+" %";
 function render(url,pre,options={}){
   const outer=node("div");outer.className="ocr-overlay";
   const geometry=pre?.geometry,valid=!!(geometry?.regions?.length||geometry?.zones?.length);
   const title=node("strong","OCR-Fundstellen auf dem Original");outer.append(title);
   const legend=node("div");legend.className="ocr-legend";
   for(const [cls,t] of [["high","≥85 %"],["medium","60–<85 %"],["low","<60 %"]]){
     const chip=node("span",t);chip.className="confidence-"+cls;legend.append(chip);
   }
   const caption=node("small","OCR-Confidence ist eine ungefähre Erkennungseinschätzung, keine Garantie für richtige Texte oder Fristen.");outer.append(legend,caption);
   const tools=node("div");tools.className="overlay-tools";outer.append(tools);
   const kind=node("select");kind.setAttribute("aria-label","OCR-Fundstellenart");
   for(const [value,text] of Object.entries(labels)){const opt=node("option",text);opt.value=value;kind.append(opt)}
   kind.value="line";kind.disabled=!valid;tools.append(kind);
   const zoom=node("select");zoom.setAttribute("aria-label","Original-Zoom");
   for(const [value,text] of [["1","Einpassen"],["2","Zoom 2×"],["3","Zoom 3×"]]){const opt=node("option",text);opt.value=value;zoom.append(opt)}
   tools.append(zoom);
   const valuesLabel=node("label"),values=node("input");values.type="checkbox";values.checked=true;values.disabled=!valid;
   valuesLabel.append(values,node("span","Werte"));valuesLabel.className="overlay-toggle";tools.append(valuesLabel);
   const scroll=node("div");scroll.className="overlay-scroll";outer.append(scroll);
   const surface=node("div");surface.className="overlay-surface zoom-1";scroll.append(surface);
   const img=node("img");img.alt="Unverändertes Original mit echten OCR-Fundstellen";img.className="scan-preview overlay-original";
   const svg=svgNode("svg",{viewBox:"0 0 "+(pre?.width||1)+" "+(pre?.height||1),preserveAspectRatio:"none","aria-label":"Tatsächliche OCR-Rechtecke"});svg.classList.add("overlay-svg");svg.setAttribute("hidden","");
   surface.append(img,svg);
   const info=node("div");info.className="overlay-info";info.setAttribute("role","status");outer.append(info);
   const list=node("div");list.className="overlay-regions";list.setAttribute("aria-label","Erkannte OCR-Fundstellen");outer.append(list);
   let mapped=false,selected=null,overlayVisible=true;const drawn=new Map();
   function adjustLabels(){
     const w=surface.clientWidth;
     if(!w||!pre?.width)return;
     const fs=Math.min(pre.height/8,Math.max(8,10.5*pre.width/w));
     for(const {text,region} of drawn.values()){text.setAttribute("font-size",fs);text.setAttribute("y",Math.max(fs,region.bbox[1]-3));}
   }
   function choose(id,fromList=false){
     const x=drawn.get(id);if(!x)return;
     selected=id;
     for(const [key,d] of drawn){d.group.classList.toggle("selected",key===id);d.button.setAttribute("aria-pressed",String(key===id))}
     info.replaceChildren(node("strong",labels[x.region.kind]+" · "+score(x.region.confidence)),node("p",(x.region.label?x.region.label+": ":"")+x.region.text));
     if(fromList&&mapped){
       const [x0,y0,x1,y1]=x.region.bbox;
       const target=options.scrollParent||scroll;target.scrollLeft=(x0+x1)/2/pre.width*surface.clientWidth-target.clientWidth/2;
       target.scrollTop=(y0+y1)/2/pre.height*surface.clientHeight-target.clientHeight/2;
     }else{
       const delta=x.button.getBoundingClientRect().top-list.getBoundingClientRect().top;
       if(delta<0||delta+x.button.offsetHeight>list.clientHeight)list.scrollTop+=delta;
     }
   }
   function redraw(){
     svg.replaceChildren();list.replaceChildren();drawn.clear();selected=null;
     if(!valid){info.textContent=geometry?.status==="unmapped"?"Erkennungsrotation lässt sich nicht sicher auf das Original abbilden. Nur Text verfügbar.":"Keine geometrischen Fundstellen aus der Vor-OCR verfügbar.";return}
     const items=kind.value==="zone"?(geometry.zones||[]).map(z=>({...z,kind:"zone"})):geometry.regions.filter(r=>r.kind===kind.value);
     info.textContent=items.length?items.length+" echte "+labels[kind.value]+"-Fundstellen"+(geometry.truncated?" · begrenzte Anzeige":"")+" · Fundstelle antippen oder in der Liste auswählen.":"Keine Fundstellen dieser Art erkannt.";
     for(const r of items){
       const [x0,y0,x1,y1]=r.bbox,cls="confidence-"+band(r.confidence);
       const group=svgNode("g",{"data-region-id":r.id,tabindex:0,role:"button","aria-label":labels[r.kind]+" "+score(r.confidence)+" "+r.text});
       group.classList.add("ocr-region",cls);
       const rect=svgNode("rect",{x:x0,y:y0,width:x1-x0,height:y1-y0,"data-confidence":r.confidence});
       const text=svgNode("text",{x:x0,y:y0,"aria-hidden":"true"});text.textContent=r.confidence==null?"":r.confidence.toFixed(0)+"%";text.classList.add("ocr-value");
       group.append(rect,text);svg.append(group);
       const b=node("button");b.type="button";b.className="overlay-region-button "+cls;b.dataset.regionId=r.id;b.setAttribute("aria-pressed","false");
       b.append(node("strong",score(r.confidence)),node("span",(r.label?r.label+": ":"")+r.text));list.append(b);
       group.addEventListener("click",()=>choose(r.id));group.addEventListener("keydown",e=>{if(e.key==="Enter"||e.key===" "){e.preventDefault();choose(r.id)}});
       b.addEventListener("click",()=>choose(r.id,true));drawn.set(r.id,{group,text,button:b,region:r});
     }
     svg.classList.toggle("hide-values",!values.checked);adjustLabels();
   }
   img.addEventListener("load",()=>{
     const pw=geometry?.coordinate_space==="ocr-processed-image-pixels"?pre.width:geometry?.original_width,ph=geometry?.coordinate_space==="ocr-processed-image-pixels"?pre.height:geometry?.original_height;
     mapped=!!valid&&img.naturalWidth===pw&&img.naturalHeight===ph;
     if(mapped&&overlayVisible)svg.removeAttribute("hidden");else svg.setAttribute("hidden","");
     if(valid&&!mapped)info.textContent="Originalabmessungen stimmen nicht mit der OCR-Orientierung überein. Rechtecke werden nicht darübergelegt.";
     adjustLabels();
   });
   img.addEventListener("error",()=>{svg.setAttribute("hidden","");info.textContent="Originalvorschau nicht lesbar.";});
   zoom.onchange=()=>{surface.className="overlay-surface zoom-"+zoom.value;adjustLabels();};
   kind.onchange=redraw;values.onchange=()=>svg.classList.toggle("hide-values",!values.checked);
   if(typeof ResizeObserver==="function"){const observer=new ResizeObserver(()=>{if(!outer.isConnected){observer.disconnect();return}adjustLabels()});observer.observe(surface)}
   if(valid&&!geometry.regions.some(r=>r.kind==="line"))kind.value=geometry.regions[0]?.kind||"zone";
   img.src=url;redraw();
   outer.lab={surface,img,svg,legend,caption,info,list,tools,heading:title,
     setKind(v){kind.value=v;redraw()},setValues(v){values.checked=v;svg.classList.toggle("hide-values",!v)},
     setZoom(v){if(options.scrollParent){const target=options.scrollParent,iw=img.naturalWidth||pre?.width||1,ih=img.naturalHeight||pre?.height||1;const fit=Math.min((target.clientWidth-16)/iw,(target.clientHeight-16)/ih);surface.style.width=Math.max(1,iw*fit*v)+"px";surface.style.margin="0 auto";adjustLabels()}else{zoom.value=String(v);zoom.onchange()}},
     setOverlay(v){overlayVisible=v;if(mapped&&v)svg.removeAttribute("hidden");else svg.setAttribute("hidden","")}
   };return outer;
 }
 return {render,band};
})();

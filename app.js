(() => {
  'use strict';
const data = window.GH_DATA, scenarios = data.scenarios, graphNodes = data.graphNodes, graphEdges = data.edges;
  const byId = new Map(scenarios.map(item => [item.id, item]));
const nodeById = new Map(graphNodes.map(node => [node.id,node]));
const incoming = new Map(graphNodes.map(node => [node.id,[]]));
const outgoing = new Map(graphNodes.map(node => [node.id,[]]));
graphEdges.forEach(edge => { if(incoming.has(edge.target)) incoming.get(edge.target).push(edge); if(outgoing.has(edge.source)) outgoing.get(edge.source).push(edge); });
  const $ = id => document.getElementById(id);
  const picker = $('scenario-picker'), options = $('scenario-options'), info = $('scenario-info');
  const viewport = $('map-viewport'), svg = $('scenario-map');
  let selected = null, toastTimer, drag = null, suppressNextMapClick = false, pinnedNodeId = null, physicsScope = new Set(), physicsAnchors = new Set(), physicsFrame = 0, physicsLast = 0, physicsLastScore = Infinity, physicsStalledFrames = 0, panX = 0, panY = 0, zoom = 1, zoomGoal = 1, zoomFrame = 0, zoomHideTimer = 0, hasDrawnMap = false;
  const nodePositions = new Map(), nodeVelocities = new Map(), labelMetrics = new Map();
  let physicsSprings = [];
  let physicsParentIds = new Set(), physicsChildIds = new Set(), physicsBaselineOverlaps = new Map();
  let renderedNodeIds = new Set(), renderedEdgeKeys = new Set(), previousNodeStatuses = new Map();
  function cookieRead(name) {
    try { const entry = document.cookie.split('; ').find(part => part.startsWith(name + '=')); if (entry) return decodeURIComponent(entry.slice(name.length + 1)); } catch (_) {}
    try { return localStorage.getItem(name); } catch (_) { return null; }
  }
  function cookieWrite(name, value) {
    try { document.cookie = name + '=' + encodeURIComponent(value) + '; max-age=31536000; path=/; SameSite=Lax'; } catch (_) {}
    try { localStorage.setItem(name, value); } catch (_) {}
  }
  function loadState() {
    let saved = {};
    try { saved = JSON.parse(cookieRead('gh_scenario_state_v2') || '{}'); } catch (_) {}
    return { status:saved.status||{}, revealed:saved.revealed||{}, positions:saved.positions||{}, theme:cookieRead('gh_scenario_theme')==='dark'?'dark':'light' };
  }
  const state = loadState();
  function saveState() { cookieWrite('gh_scenario_state_v2',JSON.stringify({status:state.status,revealed:state.revealed,positions:state.positions})); }
  function esc(value) { return String(value==null?'':value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
  function parts(item) {
    const text=item.title.replace(/^시나리오\s*\d+\s*:\s*/,'');
    const m=text.match(/^(.*?)\s*\((.*?)\)\s*$/);
    return {ko:m?m[1]:text,en:m?m[2]:''};
  }
function completeSource(id) { return (incoming.get(id)||[]).some(edge=>state.status[edge.source]==='complete'&&(edge.type==='unlocks'||edge.type==='linksto')); }
  function statusOf(id) {
    const saved=state.status[id],base=nodeById.get(id).status;
    if(saved&&saved!=='incomplete')return saved;
    if(completeSource(id)||state.revealed[id])return 'incomplete';
    if(saved==='incomplete'&&base!=='hidden'&&base!=='locked')return saved;
    return base;
  }
  function clearChildLockOverrides(id) {
    (outgoing.get(id)||[]).filter(edge=>edge.type==='unlocks'||edge.type==='linksto').forEach(edge=>{
      const childStatus=state.status[edge.target];
      if(childStatus==='hidden'||childStatus==='locked'){
        delete state.status[edge.target];
        delete state.revealed[edge.target];
      }
    });
  }
  function edgeIsVisible(edge) {
    const sourceStatus=statusOf(edge.source),targetStatus=statusOf(edge.target);
    if(edge.type==='unlocks'||edge.type==='linksto')return sourceStatus==='complete'&&targetStatus!=='hidden'&&targetStatus!=='locked';
    if(edge.type==='requiredby')return visible(edge.source)&&visible(edge.target)&&sourceStatus!=='complete'&&edge.source!==21&&edge.target!==26;
    if(edge.type==='blocks')return sourceStatus==='complete'&&targetStatus!=='complete'&&blockedByComplete(edge.target);
    return false;
  }
  function edgePath(a,b,edge) {
    if(edge.type==='requiredby'){
      const dx=b.x-a.x,dy=b.y-a.y,length=Math.hypot(dx,dy)||1,offset=48;
      const bend=(edge.source<edge.target?1:-1)*offset;
      const cx=(a.x+b.x)/2-(dy/length)*bend,cy=(a.y+b.y)/2+(dx/length)*bend;
      return 'M '+a.x+' '+a.y+' Q '+cx+' '+cy+' '+b.x+' '+b.y;
    }
    return 'M '+a.x+' '+a.y+' L '+b.x+' '+b.y;
  }
  function updateMapGeometry(){
    svg.querySelectorAll('.map-node').forEach(element=>{const p=nodePositions.get(Number(element.dataset.id));if(p)element.setAttribute('transform','translate('+p.x+' '+p.y+')');});
    svg.querySelectorAll('.map-edge[data-edge-index]').forEach(element=>{const edge=graphEdges[Number(element.dataset.edgeIndex)],a=edge&&nodePositions.get(edge.source),b=edge&&nodePositions.get(edge.target);if(a&&b)element.setAttribute('d',edgePath(a,b,edge));});
  }
  function measureNodeLabels(){
    labelMetrics.clear();
    svg.querySelectorAll('.map-node').forEach(group=>{
      const id=Number(group.dataset.id),text=group.querySelector('text');if(!text)return;
      try{const box=text.getBBox();labelMetrics.set(id,{x:box.x+box.width/2,y:box.y+box.height/2,halfWidth:box.width/2,halfHeight:box.height/2});}
      catch(_){labelMetrics.set(id,{x:0,y:-14,halfWidth:Math.max(12,(text.textContent||'').length*3),halfHeight:6});}
    });
  }
  function capturePhysicsBaseline(){
    physicsBaselineOverlaps=new Map();
    const shown=graphNodes.filter(node=>visible(node.id));
    for(let i=0;i<shown.length;i++)for(let j=i+1;j<shown.length;j++){
      const aId=shown[i].id,bId=shown[j].id,ma=labelMetrics.get(aId),mb=labelMetrics.get(bId);if(!ma||!mb)continue;
      const a=positionOf(aId),b=positionOf(bId),dx=(b.x+mb.x)-(a.x+ma.x),dy=(b.y+mb.y)-(a.y+ma.y),overlapX=ma.halfWidth+mb.halfWidth+7-Math.abs(dx),overlapY=ma.halfHeight+mb.halfHeight+4-Math.abs(dy);
      if(overlapX>0&&overlapY>0)physicsBaselineOverlaps.set(aId+':'+bId,Math.min(overlapX,overlapY));
    }
  }
  function buildPhysicsScope(rootId){
    const scope=new Set([rootId]),directParents=[];physicsAnchors.clear();
    graphEdges.forEach(edge=>{
      if((edge.type!=='unlocks'&&edge.type!=='linksto')||edge.target!==rootId||!visible(edge.source)||statusOf(edge.source)!=='complete')return;
      scope.add(edge.source);directParents.push(edge.source);
    });
    let frontier=[rootId,...directParents];
    for(let depth=0;depth<4;depth++){
      const next=[];
      graphEdges.forEach(edge=>{
        if((edge.type!=='unlocks'&&edge.type!=='linksto')||!visible(edge.source)||!visible(edge.target)||statusOf(edge.source)!=='complete')return;
        if(frontier.includes(edge.source)&&!scope.has(edge.target)){scope.add(edge.target);next.push(edge.target);}
      });
      frontier=next;if(!frontier.length)break;
    }
    return scope;
  }
  function activeSprings(scope){
    const springs=[],seen=new Set();physicsParentIds=new Set();physicsChildIds=new Set();
    graphEdges.forEach(edge=>{
      if((edge.type!=='unlocks'&&edge.type!=='linksto')||!visible(edge.source)||!visible(edge.target)||statusOf(edge.source)!=='complete'||!scope.has(edge.source)||!scope.has(edge.target))return;
      const key='e:'+edge.source+':'+edge.target;
      if(seen.has(key))return;
      const sourceNode=nodeById.get(edge.source),targetNode=nodeById.get(edge.target),dx=(targetNode.x-sourceNode.x)*.5,dy=(targetNode.y-sourceNode.y)*.5;
      const length=Math.hypot(dx,dy);
      springs.push({kind:'edge',source:edge.source,target:edge.target,offsetX:dx*.8,offsetY:Math.max(24,Math.abs(dy)*.8),maxLength:Math.max(144,length*1.08)});
      physicsParentIds.add(edge.source);physicsChildIds.add(edge.target);
      seen.add(key);
    });
    return springs;
  }
  function persistNodePositions(){
    nodePositions.forEach((p,id)=>{state.positions[id]={x:Math.round((p.x-2000)*2),y:Math.round((p.y-100)*2)};});saveState();
  }
  function startPhysics(){if(!physicsFrame){physicsLast=performance.now();physicsLastScore=Infinity;physicsStalledFrames=0;physicsFrame=requestAnimationFrame(stepPhysics);}}
  function stepPhysics(now){
    const dt=Math.min(.032,Math.max(.001,(now-physicsLast)/1000));physicsLast=now;
    const ids=graphNodes.filter(node=>visible(node.id)&&physicsScope.has(node.id)).map(node=>node.id),forces=new Map(ids.map(id=>[id,{x:0,y:0}])),springs=physicsSprings,collisionIds=graphNodes.filter(node=>visible(node.id)).map(node=>node.id);
    springs.forEach(link=>{
      const a=positionOf(link.source),b=positionOf(link.target),va=nodeVelocities.get(link.source),vb=nodeVelocities.get(link.target),dx=b.x-a.x,dy=b.y-a.y,distance=Math.hypot(dx,dy)||.001,fa=forces.get(link.source),fb=forces.get(link.target);
      const errorX=dx-link.offsetX,errorY=dy-link.offsetY,relativeX=vb.x-va.x,relativeY=vb.y-va.y,strengthX=errorX*8+relativeX*3.5,strengthY=errorY*8+relativeY*3.5;
      const excess=Math.max(0,distance-link.maxLength),radialPull=excess>0?Math.min(600,20+120*Math.log1p(excess/60)):0,ux=dx/distance,uy=dy/distance;
      if(fa&&excess>0){fa.x+=ux*radialPull*.75;fa.y+=uy*radialPull*.75;}
      if(fb){fb.x-=errorX*8+relativeX*3.5+ux*radialPull;fb.y-=errorY*8+relativeY*3.5+uy*radialPull;}
    });
    const collisionCorrections=new Map(ids.map(id=>[id,{x:0,y:0}]));
    let unresolvedCollision=false,collisionScore=0;
    for(let i=0;i<collisionIds.length;i++)for(let j=i+1;j<collisionIds.length;j++){
      const idA=collisionIds[i],idB=collisionIds[j],fa=forces.get(idA),fb=forces.get(idB);if(!fa&&!fb)continue;
      const movableA=!!fa&&idA!==pinnedNodeId&&!physicsAnchors.has(idA),movableB=!!fb&&idB!==pinnedNodeId&&!physicsAnchors.has(idB);if(!movableA&&!movableB)continue;
      const a=positionOf(idA),b=positionOf(idB),ma=labelMetrics.get(idA),mb=labelMetrics.get(idB);if(!ma||!mb)continue;
      const ax=a.x+ma.x,ay=a.y+ma.y,bx=b.x+mb.x,by=b.y+mb.y,dx=bx-ax,dy=by-ay;
      const overlapX=ma.halfWidth+mb.halfWidth+7-Math.abs(dx),overlapY=ma.halfHeight+mb.halfHeight+4-Math.abs(dy);
      if(overlapX<=0||overlapY<=0)continue;
      const key=idA+':'+idB,extraPenetration=Math.min(overlapX,overlapY)-(physicsBaselineOverlaps.get(key)||0);
      if(extraPenetration<=2)continue;
      collisionScore+=extraPenetration;
      let axis,direction;
      if(overlapX<overlapY){axis='x';direction=dx===0?(idA<idB?-1:1):Math.sign(dx);const force=Math.min(320,extraPenetration*24);if(fa)fa.x-=direction*force;if(fb)fb.x+=direction*force;}
      else{axis='y';direction=dy===0?(idA<idB?-1:1):Math.sign(dy);const force=Math.min(220,extraPenetration*18);if(fa)fa.y-=direction*force;if(fb)fb.y+=direction*force;}
      unresolvedCollision=true;
      const correction=Math.min(1.5,extraPenetration*.025),ca=collisionCorrections.get(idA),cb=collisionCorrections.get(idB);
      if(movableA&&movableB){ca[axis]-=direction*correction*.5;cb[axis]+=direction*correction*.5;}
      else if(movableA)ca[axis]-=direction*correction;
      else if(movableB)cb[axis]+=direction*correction;
    }
    let moving=false;
    ids.forEach(id=>{
      const p=positionOf(id),v=nodeVelocities.get(id),f=forces.get(id);
      if(id===pinnedNodeId||physicsAnchors.has(id)){v.x=0;v.y=0;return;}
      v.x=(v.x+f.x*dt*1.1)*Math.exp(-3.2*dt);v.y=(v.y+f.y*dt*1.1)*Math.exp(-3.2*dt);
      const speed=Math.hypot(v.x,v.y),speedLimit=(physicsParentIds.has(id)&&!physicsChildIds.has(id)?140:280)*1.1;
      if(speed>speedLimit){v.x*=speedLimit/speed;v.y*=speedLimit/speed;}
      p.x+=v.x*dt;p.y+=v.y*dt;
      if(Math.hypot(v.x,v.y)>.45)moving=true;
    });
    collisionCorrections.forEach((correction,id)=>{
      const p=positionOf(id),length=Math.hypot(correction.x,correction.y),scale=length>3?3/length:1;
      p.x+=correction.x*scale;p.y+=correction.y*scale;
    });
    let constrained=false,springScore=0;
    springs.forEach(link=>{
      const a=positionOf(link.source),b=positionOf(link.target),dx=b.x-a.x,dy=b.y-a.y,sourceFixed=link.source===pinnedNodeId||physicsAnchors.has(link.source),targetFixed=link.target===pinnedNodeId||physicsAnchors.has(link.target);
      if(link.target===pinnedNodeId&&!sourceFixed){const excess=Math.max(0,Math.hypot(dx,dy)-link.maxLength);springScore+=excess;if(excess>1)constrained=true;return;}
      if(!(sourceFixed&&targetFixed)){const error=Math.hypot(dx-link.offsetX,dy-link.offsetY);springScore+=error;if(error>2)constrained=true;}
    });
    updateMapGeometry();
    const score=collisionScore+springScore;
    if(physicsLastScore-score>.05)physicsStalledFrames=0;else physicsStalledFrames++;
    physicsLastScore=score;
    if((moving||constrained||unresolvedCollision)&&physicsStalledFrames<90)physicsFrame=requestAnimationFrame(stepPhysics);
    else{physicsFrame=0;if(!drag||drag.kind!=='node'){pinnedNodeId=null;physicsAnchors.clear();}persistNodePositions();}
  }
  function blockedByComplete(id) {
    const status=statusOf(id);
    if(status!=='incomplete'&&status!=='attempted')return false;
    const complete=sourceId=>statusOf(sourceId)==='complete';
    if(id!==27&&id!==31&&id!==33&& (incoming.get(id)||[]).some(edge=>edge.type==='blocks'&&complete(edge.source)))return true;
    if((id===27||id===31)&&!complete(21)&&complete(35))return true;
    if(id===33&&((!complete(24)||complete(42))&&complete(34)))return true;
    if(id===33&&!complete(25)&&complete(42))return true;
    if(id===34&&complete(33)&&complete(25))return true;
    return false;
  }
function visible(id) { return statusOf(id)!=='hidden'; }
  function positionOf(id){
    if(!nodePositions.has(id)){
      const node=nodeById.get(id),saved=state.positions[id]||node;
      nodePositions.set(id,{x:2000+(saved.x||0)*.5,y:100+(saved.y||0)*.5});
      nodeVelocities.set(id,{x:0,y:0});
    }
    return nodePositions.get(id);
  }
  const statusText={incomplete:'미완료',attempted:'시도함',complete:'완료',blocked:'차단',requirements:'요구 조건 미충족',hidden:'숨김'};
function labelOf(id){const status=statusOf(id),item=byId.get(id);if(status==='hidden'||status==='locked')return '#'+id+' | Status: '+status;return '#'+id+' '+(item?parts(item).ko:nodeById.get(id).name)+' | Status: '+status;}
  function mdInline(text) {
    let out=esc(text);
    out=out.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,'<a href="$2" target="_blank" rel="noreferrer">$1</a>');
    out=out.replace(/\x60([^\x60]+)\x60/g,'<code>$1</code>');
    out=out.replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>').replace(/__(.+?)__/g,'<strong>$1</strong>');
    return out.replace(/(^|[^*])\*([^*]+)\*/g,'$1<em>$2</em>');
  }
  function renderMarkdown(source) {
    const lines=String(source||'').replace(/\r/g,'').split('\n');
    let html='',para=[],list='',table=false,code=false,codeLines=[];
    function flush(){if(para.length){html+='<p>'+mdInline(para.join(' '))+'</p>';para=[];}}
    function closeList(){if(list){html+='</'+list+'>';list='';}}
    function closeTable(){if(table){html+='</tbody></table>';table=false;}}
    for(const line of lines){
      if(line.trim().startsWith(String.fromCharCode(96).repeat(3))){flush();closeList();closeTable();if(code){html+='<pre><code>'+esc(codeLines.join('\n'))+'</code></pre>';codeLines=[];code=false;}else code=true;continue;}
      if(code){codeLines.push(line);continue;}
      if(!line.trim()){flush();closeList();closeTable();continue;}
      if(/^\s*\|/.test(line)){
        flush();closeList();const cells=line.trim().replace(/^\|/,'').replace(/\|$/,'').split('|').map(c=>c.trim());
        if(cells.every(c=>/^:?-{3,}:?$/.test(c)))continue;
        if(!table){html+='<table><thead><tr>'+cells.map(c=>'<th>'+mdInline(c)+'</th>').join('')+'</tr></thead><tbody>';table=true;}
        else html+='<tr>'+cells.map(c=>'<td>'+mdInline(c)+'</td>').join('')+'</tr>';
        continue;
      }
      closeTable();
      const h=line.match(/^(#{1,4})\s+(.+)$/);
      if(h){flush();closeList();const n=Math.min(h[1].length+1,5);html+='<h'+n+'>'+mdInline(h[2])+'</h'+n+'>';continue;}
      if(/^\s*([-*_])\1\1+\s*$/.test(line)){flush();closeList();html+='<hr>';continue;}
      const quote=line.match(/^>\s?(.*)$/);
      if(quote){flush();closeList();html+='<blockquote>'+mdInline(quote[1])+'</blockquote>';continue;}
      const bullet=line.match(/^\s*[-*+]\s+(.+)$/),number=line.match(/^\s*\d+[.)]\s+(.+)$/);
      if(bullet||number){flush();const type=bullet?'ul':'ol';if(list!==type){closeList();list=type;html+='<'+type+'>';}html+='<li>'+mdInline((bullet||number)[1])+'</li>';continue;}
      closeList();para.push(line.trim());
    }
    flush();closeList();closeTable();
    if(code)html+='<pre><code>'+esc(codeLines.join('\n'))+'</code></pre>';
    return html;
  }
  function completeLabel(item){return '#'+item.id+' '+parts(item).ko;}
  function drawOptions(query) {
    const q=String(query||'').trim().toLocaleLowerCase('ko');
    const found=scenarios.filter(item=>!q||String(item.id).includes(q)||item.title.toLocaleLowerCase('ko').includes(q));
    options.innerHTML=found.map(item=>'<div class="option-row" role="option" data-pick="'+item.id+'"><span class="option-title">'+esc(labelOf(item.id))+'</span></div>').join('')||'<div class="option-row option-empty">검색 결과가 없습니다.</div>';
    options.classList.add('open');
  }
  function setTab(which) {
    const show=which==='info';
    $('info-tab').classList.toggle('active',show);
    $('info-tab').setAttribute('aria-selected',String(show));
    info.hidden=!show;document.body.classList.toggle('info-open',show);
  }
  function renderInfo() {
    if(selected==null){info.innerHTML='<p class="empty-selection">시나리오를 선택해 정보를 확인하세요.</p>';return;}
    const item=byId.get(selected),title=parts(item),status=statusOf(item.id);
    if(status==='hidden'||status==='locked'){info.innerHTML='<h2># '+selected+'</h2><button class="save-notes" id="reveal-scenario">'+(status==='hidden'?'Show':'Unlock')+'</button>';return;}
    const toggles=['incomplete','attempted','complete'].map(s=>'<button type="button" data-status="'+s+'" class="'+(status===s?'active':'')+'">'+statusText[s]+'</button>').join('');
    const parents=(incoming.get(item.id)||[]).filter(e=>e.type==='unlocks'||e.type==='linksto').map(e=>e.source),children=status==='complete'?(outgoing.get(item.id)||[]).filter(e=>e.type==='unlocks'||e.type==='linksto').map(e=>e.target):[];
    let related='';
    if(parents.length||children.length){
      related='<div class="connection-list"><h3>시나리오 연결</h3>'+
        (parents.length?'<div><small>해금 경로</small><br>'+parents.map(id=>'<button class="connection-chip" data-jump="'+id+'">#'+id+' '+esc(parts(byId.get(id)).ko)+'</button>').join('')+'</div>':'')+
        (children.length?'<div><small>완료 시 해금</small><br>'+children.map(id=>'<button class="connection-chip" data-jump="'+id+'">#'+id+' '+esc(parts(byId.get(id)).ko)+'</button>').join('')+'</div>':'')+'</div>';
    }
    info.innerHTML='<h2>#'+item.id+' '+esc(title.ko)+'</h2>'+
      (title.en?'<p class="scenario-original">'+esc(title.en)+'</p>':'')+
      '<div class="info-actions"><button class="material-button" id="open-pages">시나리오 페이지</button>'+(selected>51?'<button class="material-button" id="lock-scenario">Lock Scenario</button>':'<button class="material-button" id="hide-scenario">Hide Scenario</button>')+'</div>'+ 
      '<div class="status-toggle" role="group" aria-label="시나리오 상태">'+toggles+'</div>'+
      '<label class="notes-label" for="scenario-notes">시나리오 메모</label><textarea id="scenario-notes" placeholder="메모를 입력하세요."></textarea>'+
      '<div class="notes-actions"><button class="save-notes" id="save-notes">메모 저장</button><span class="notes-hint">입력 시 자동 저장</span></div>'+related;
    $('scenario-notes').value=cookieRead('gh_scenario_note_'+item.id)||'';
  }
  function drawMap() {
    const shown=graphNodes.filter(n=>visible(n.id)),point=new Map(),shapes=[],nextNodeIds=new Set(),nextEdgeKeys=new Set(),nextNodeStatuses=new Map();
    shown.forEach(n=>point.set(n.id,positionOf(n.id)));
    const drawnConnections=new Set();
    graphEdges.forEach((e,index)=>{if(!point.has(e.source)||!point.has(e.target)||!edgeIsVisible(e))return;const a=point.get(e.source),b=point.get(e.target),pair=[e.source,e.target].sort((x,y)=>x-y).join(':'),key=pair+':'+e.type;if(drawnConnections.has(key))return;drawnConnections.add(key);nextEdgeKeys.add(key);const cls=e.type==='blocks'?'blocked-edge':e.type==='requiredby'?'required-edge':e.type==='linksto'?'link-edge':'';const enter=hasDrawnMap&&!renderedEdgeKeys.has(key)?' reveal-in':'';shapes.push('<path class="map-edge '+cls+enter+'" data-edge-index="'+index+'" d="'+edgePath(a,b,e)+'"/>');});
    shown.forEach(n=>{const p=point.get(n.id),s=statusOf(n.id),visual=blockedByComplete(n.id)?'blocked':s,item=byId.get(n.id),name=(s==='locked'||s==='hidden')?'#'+n.id:(item?parts(item).ko:n.name),enter=hasDrawnMap&&!renderedNodeIds.has(n.id)?' reveal-in':'',changed=hasDrawnMap&&previousNodeStatuses.has(n.id)&&previousNodeStatuses.get(n.id)!==visual?' status-change':'',selectedClass=selected===n.id?' selected':'';nextNodeIds.add(n.id);nextNodeStatuses.set(n.id,visual);shapes.push('<g class="map-node'+enter+changed+selectedClass+'" data-id="'+n.id+'" data-status="'+visual+'" data-selected="'+(selected===n.id)+'" tabindex="0" role="button" transform="translate('+p.x+' '+p.y+')"><title>'+esc(labelOf(n.id))+'</title><circle class="node-hitarea" cx="0" cy="0" r="15"/><text x="0" y="-14">'+esc(name.startsWith('#')?name:'#'+n.id+' '+name)+'</text><circle class="node-dot" cx="0" cy="0" r="7"/></g>');});
    svg.innerHTML=shapes.join('');svg.setAttribute('viewBox','0 0 4000 3000');svg.style.width='4000px';svg.style.height='3000px';measureNodeLabels();applyTransform();
    renderedNodeIds=nextNodeIds;renderedEdgeKeys=nextEdgeKeys;previousNodeStatuses=nextNodeStatuses;hasDrawnMap=true;
  }
  function selectScenario(id) {
    selected=Number(id);const item=byId.get(selected);if(!item)return;
    picker.value='';options.classList.remove('open');setTab('info');renderInfo();drawMap();centerMap();
  }
  function clearSelection(){selected=null;picker.value='';options.classList.remove('open');setTab('key');renderInfo();drawMap();}
  function openPages(docIndex) {
    const heading=$('pages-heading'),body=$('pages-body');
    if(docIndex!=null){const doc=data.documents[docIndex];if(!doc)return;heading.textContent=doc.title;body.innerHTML=renderMarkdown(doc.content);}
    else{const item=byId.get(selected);if(!item)return;heading.textContent=completeLabel(item);body.innerHTML=renderMarkdown(item.content);}
    $('scenario-pages').showModal();
  }
  function refresh(){saveState();renderInfo();drawOptions(picker.value);options.classList.remove('open');drawMap();}
  function toast(text){$('toast').textContent=text;$('toast').classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('toast').classList.remove('show'),1600);}
  function exportProgress(){
    const nodes=[];
    graphNodes.forEach(node=>{
      const item={id:node.id},status=statusOf(node.id),live=nodePositions.get(node.id),position=live?{x:Math.round((live.x-2000)*2),y:Math.round((live.y-100)*2)}:state.positions[node.id],notes=cookieRead('gh_scenario_note_'+node.id)||'';
      if(status!==node.status)item.status=status;
      if(position){if(position.x!==node.x)item.x=position.x;if(position.y!==node.y)item.y=position.y;}
      if(notes)item.notes=notes;
      if(Object.keys(item).length>1)nodes.push(item);
    });
    return JSON.stringify({nodes,version:'2'});
  }
  function importProgress(raw){
    const parsed=JSON.parse(raw);
    if(!parsed||!Array.isArray(parsed.nodes))throw new Error('형식이 올바르지 않습니다. nodes 배열이 필요합니다.');
    const statusSet=new Set(['incomplete','attempted','complete','hidden','locked']);
    const clean=[];
    parsed.nodes.forEach(entry=>{
      if(!entry||!Number.isInteger(Number(entry.id))||!nodeById.has(Number(entry.id)))throw new Error('알 수 없는 시나리오 번호가 포함되어 있습니다.');
      if(entry.status!=null&&!statusSet.has(entry.status))throw new Error('지원하지 않는 시나리오 상태입니다.');
      if(entry.notes!=null&&typeof entry.notes!=='string')throw new Error('메모 형식이 올바르지 않습니다.');
      if((entry.x!=null&&!Number.isFinite(Number(entry.x)))||(entry.y!=null&&!Number.isFinite(Number(entry.y))))throw new Error('노드 위치 형식이 올바르지 않습니다.');
      clean.push({...entry,id:Number(entry.id)});
    });
    state.status={};state.revealed={};state.positions={};nodePositions.clear();nodeVelocities.clear();physicsSprings=[];physicsScope.clear();physicsAnchors.clear();
    scenarios.forEach(item=>cookieWrite('gh_scenario_note_'+item.id,''));
    clean.forEach(entry=>{
      const base=nodeById.get(entry.id);
      if(entry.status&&entry.status!==base.status)state.status[entry.id]=entry.status;
      if(entry.status==='incomplete'&&(base.status==='hidden'||base.status==='locked'))state.revealed[entry.id]=true;
      if(entry.x!=null||entry.y!=null)state.positions[entry.id]={x:entry.x==null?base.x:Number(entry.x),y:entry.y==null?base.y:Number(entry.y)};
      if(entry.notes)cookieWrite('gh_scenario_note_'+entry.id,entry.notes);
    });
    saveState();
    selected=null;picker.value='';setTab('info');renderInfo();drawOptions('');options.classList.remove('open');drawMap();centerMap();
  }
  function centerMap(){
    const id=selected!=null&&visible(selected)?selected:1;
    const node=graphNodes.find(n=>n.id===id);if(!node)return;
    const p=positionOf(id),x=p.x,y=p.y;
    const drawer=window.innerWidth<=600?0:Math.min(450,Math.max(300,window.innerWidth*.35));
    const targetZoom=zoom;animateView(drawer+(window.innerWidth-drawer)/2-x*targetZoom,window.innerHeight/2-y*targetZoom,targetZoom);
  }
  function applyTransform(){svg.style.transform='translate('+panX+'px,'+panY+'px) scale('+zoom+')';$('zoom-readout').textContent=Math.round(zoom*100)+'%';}
  function animateView(targetX,targetY,targetZoom,duration=320){
    if(zoomFrame)cancelAnimationFrame(zoomFrame);
    zoomGoal=targetZoom;
    const fromX=panX,fromY=panY,fromZoom=zoom,start=performance.now();
    function frame(now){const t=Math.min(1,(now-start)/duration),eased=1-Math.pow(1-t,3);panX=fromX+(targetX-fromX)*eased;panY=fromY+(targetY-fromY)*eased;zoom=fromZoom+(targetZoom-fromZoom)*eased;applyTransform();if(t<1)zoomFrame=requestAnimationFrame(frame);else zoomFrame=0;}
    zoomFrame=requestAnimationFrame(frame);
  }
  function showZoomReset(){const tools=$('map-tools');tools.classList.add('zooming');clearTimeout(zoomHideTimer);zoomHideTimer=setTimeout(()=>tools.classList.remove('zooming'),1700);}
  function resetZoom(){
    const id=selected!=null&&visible(selected)?selected:1,node=graphNodes.find(n=>n.id===id);if(!node)return;
    const p=positionOf(id),x=p.x,y=p.y,drawer=window.innerWidth<=600?0:Math.min(450,Math.max(300,window.innerWidth*.35));
    animateView(drawer+(window.innerWidth-drawer)/2-x,window.innerHeight/2-y,1);showZoomReset();
  }

  picker.addEventListener('focus',()=>drawOptions(picker.value));
  picker.addEventListener('input',()=>drawOptions(picker.value));
  picker.addEventListener('keydown',event=>{
    if(event.key==='Escape')options.classList.remove('open');
    if(event.key==='Enter'){const first=options.querySelector('[data-pick]');if(first)selectScenario(first.dataset.pick);}
  });
  $('clear-selection').addEventListener('click',clearSelection);
  $('info-tab').addEventListener('click',()=>setTab('info'));
  $('theme-toggle').addEventListener('click',()=>{
    state.theme=state.theme==='dark'?'light':'dark';document.body.classList.toggle('dark',state.theme==='dark');
    $('theme-toggle').textContent=state.theme==='dark'?'라이트 모드':'다크 모드';cookieWrite('gh_scenario_theme',state.theme);
  });
  $('import-export-open').addEventListener('click',()=>{$('import-export-text').value=exportProgress();$('import-export-error').textContent='';$('import-export-dialog').showModal();});
  $('import-export-close').addEventListener('click',()=>$('import-export-dialog').close());
  $('import-export-copy').addEventListener('click',async()=>{
    const field=$('import-export-text');field.select();
    try{await navigator.clipboard.writeText(field.value);}catch(_){document.execCommand('copy');}
    toast('내보내기 내용을 복사했습니다.');
  });
  $('import-export-import').addEventListener('click',()=>{
    $('import-export-error').textContent='';
    try{importProgress($('import-export-text').value);$('import-export-dialog').close();toast('진행 데이터를 가져왔습니다.');}
    catch(error){$('import-export-error').textContent=error.message||'올바른 JSON이 아닙니다.';}
  });
  $('center-map').addEventListener('click',centerMap);
  $('zoom-reset').addEventListener('click',resetZoom);
  $('zoom-reset').addEventListener('pointerenter',()=>clearTimeout(zoomHideTimer));
  $('zoom-reset').addEventListener('pointerleave',()=>{zoomHideTimer=setTimeout(()=>$('map-tools').classList.remove('zooming'),1000);});
  $('close-pages').addEventListener('click',()=>$('scenario-pages').close());
  $('scenario-pages').addEventListener('click',event=>{if(event.target===$('scenario-pages'))$('scenario-pages').close();});
  options.addEventListener('click',event=>{const row=event.target.closest('[data-pick]');if(row)selectScenario(row.dataset.pick);});
  info.addEventListener('click',event=>{
    const status=event.target.closest('[data-status]');
    if(status&&selected!=null){state.status[selected]=status.dataset.status;if(status.dataset.status==='complete')clearChildLockOverrides(selected);refresh();toast('진행 상태를 저장했습니다.');return;}
    if(event.target.closest('#reveal-scenario')&&selected!=null){delete state.status[selected];state.revealed[selected]=true;refresh();toast('시나리오를 공개했습니다.');return;}
    if(event.target.closest('#hide-scenario')&&selected!=null){state.revealed[selected]=false;state.status[selected]='hidden';refresh();toast('시나리오를 숨겼습니다.');return;}
    if(event.target.closest('#lock-scenario')&&selected!=null){state.status[selected]='locked';refresh();toast('시나리오를 잠갔습니다.');return;}
    if(event.target.closest('#open-pages')){openPages();return;}
    const jump=event.target.closest('[data-jump]');if(jump)selectScenario(jump.dataset.jump);
  });
  info.addEventListener('click',event=>{
    if(event.target.closest('#save-notes')&&selected!=null){cookieWrite('gh_scenario_note_'+selected,$('scenario-notes').value);toast('메모를 저장했습니다.');}
  });
  info.addEventListener('input',event=>{
    if(event.target.id==='scenario-notes'&&selected!=null)cookieWrite('gh_scenario_note_'+selected,event.target.value);
  });
  document.addEventListener('click',event=>{
    if(!event.target.closest('.select-wrap'))options.classList.remove('open');
    if(suppressNextMapClick){suppressNextMapClick=false;return;}
    const node=event.target.closest('.map-node');if(node)selectScenario(node.dataset.id);
  });
  viewport.addEventListener('pointerdown',event=>{
    if(zoomFrame){cancelAnimationFrame(zoomFrame);zoomFrame=0;zoomGoal=zoom;}
    const node=event.target.closest('.map-node'),rect=viewport.getBoundingClientRect();
    if(node){
      const id=Number(node.dataset.id),p=positionOf(id),mapX=(event.clientX-rect.left-panX)/zoom,mapY=(event.clientY-rect.top-panY)/zoom;
      pinnedNodeId=id;physicsScope=buildPhysicsScope(id);physicsSprings=activeSprings(physicsScope);capturePhysicsBaseline();physicsLastScore=Infinity;physicsStalledFrames=0;physicsScope.forEach(nodeId=>{const velocity=nodeVelocities.get(nodeId);if(velocity){velocity.x=0;velocity.y=0;}});node.classList.add('dragging-node');drag={kind:'node',id,nodeElement:node,x:event.clientX,y:event.clientY,offsetX:p.x-mapX,offsetY:p.y-mapY,moved:false};
    }else drag={kind:'pan',x:event.clientX,y:event.clientY,panX,panY,moved:false};
    event.preventDefault();
    viewport.setPointerCapture(event.pointerId);viewport.classList.add('dragging');
  });
  viewport.addEventListener('pointermove',event=>{
    if(!drag)return;const dx=event.clientX-drag.x,dy=event.clientY-drag.y;
    if(!drag.moved&&Math.hypot(dx,dy)<4)return;drag.moved=true;
    if(drag.kind==='node'){
      const rect=viewport.getBoundingClientRect(),p=positionOf(drag.id);p.x=(event.clientX-rect.left-panX)/zoom+drag.offsetX;p.y=(event.clientY-rect.top-panY)/zoom+drag.offsetY;
      const v=nodeVelocities.get(drag.id);v.x=0;v.y=0;updateMapGeometry();startPhysics();
    }else{panX=drag.panX+dx;panY=drag.panY+dy;applyTransform();}
  });
  function endDrag(){if(drag&&drag.nodeElement)drag.nodeElement.classList.remove('dragging-node');drag=null;viewport.classList.remove('dragging');}
  viewport.addEventListener('pointerup',()=>{
    const ended=drag;
    if(ended&&ended.kind==='node'){
      suppressNextMapClick=true;setTimeout(()=>{suppressNextMapClick=false;},0);
      if(ended.moved){pinnedNodeId=ended.id;startPhysics();}
      else{pinnedNodeId=null;physicsAnchors.clear();selectScenario(ended.id);}
    }
    endDrag();
  });
  viewport.addEventListener('pointercancel',()=>{if(drag&&drag.kind==='node'){pinnedNodeId=null;startPhysics();}endDrag();});
  viewport.addEventListener('wheel',event=>{
    event.preventDefault();if(drag){if(drag.kind==='node')pinnedNodeId=null;endDrag();startPhysics();}if(zoomFrame){cancelAnimationFrame(zoomFrame);zoomFrame=0;}
    const rect=viewport.getBoundingClientRect(),x=event.clientX-rect.left,y=event.clientY-rect.top;
    const targetZoom=Math.max(.2,Math.min(3,zoomGoal*Math.exp(-event.deltaY*.001)));
    const mapX=(x-panX)/zoom,mapY=(y-panY)/zoom;
    animateView(x-mapX*targetZoom,y-mapY*targetZoom,targetZoom,240);showZoomReset();
  },{passive:false});
  viewport.addEventListener('keydown',event=>{
    const node=event.target.closest('.map-node');
    if(node&&(event.key==='Enter'||event.key===' ')){event.preventDefault();selectScenario(node.dataset.id);}
  });
  window.addEventListener('resize',drawMap);
  document.body.classList.toggle('dark',state.theme==='dark');$('theme-toggle').textContent=state.theme==='dark'?'라이트 모드':'다크 모드';
  setTab('info');renderInfo();drawOptions('');options.classList.remove('open');drawMap();requestAnimationFrame(centerMap);
})();




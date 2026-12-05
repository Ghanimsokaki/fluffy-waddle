import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

const el=id=>document.getElementById(id);
const blankCode=`<!doctype html>
<html><head><meta charset="utf-8"><style>
body{margin:0;background:#111128;color:white;font:16px system-ui;display:grid;place-items:center;height:100vh;overflow:hidden}
.orb{width:100px;height:100px;background:linear-gradient(135deg,#9d82ff,#5fe1d7);border-radius:32%;box-shadow:0 0 60px #8c64ff88;animation:dance 2s ease-in-out infinite alternate}
@keyframes dance{to{transform:translateY(-70px) rotate(90deg);border-radius:50%}}
</style></head><body><div class="orb"></div></body></html>`;
const gameCode=`<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;background:#151426;color:white;font:16px system-ui;text-align:center}canvas{max-width:100%;background:#211f3b;border-radius:18px}p{color:#d3cafa}</style></head><body><h2>Star Catcher</h2><p>Use ← → or A / D. Catch the falling stars!</p><canvas id="game" width="600" height="350"></canvas><p id="score">Score: 0</p><script>
const c=document.querySelector('canvas'),x=c.getContext('2d'),keys={};let player=300,star={x:100,y:0},score=0;
onkeydown=e=>keys[e.key.toLowerCase()]=true;onkeyup=e=>keys[e.key.toLowerCase()]=false;
function loop(){player=Math.max(20,Math.min(580,player+(keys.arrowright||keys.d?5:0)-(keys.arrowleft||keys.a?5:0)));star.y+=2.5;if(star.y>310){if(Math.abs(star.x-player)<35)score++;star={x:30+Math.random()*540,y:0}}x.clearRect(0,0,600,350);x.fillStyle='#9d82ff';x.fillRect(player-28,310,56,14);x.fillStyle='#63ead5';x.beginPath();x.arc(star.x,star.y,9,0,7);x.fill();document.querySelector('#score').textContent='Score: '+score;requestAnimationFrame(loop)}loop();<\/script></body></html>`;
const initial=()=>({version:1,objects:[{id:'base',name:'Platform',type:'box',color:'#7b68db',x:0,y:-0.45,z:0,sx:12,sy:.8,sz:12,animation:'none'},{id:'cube',name:'Cube',type:'box',color:'#a18cff',x:0,y:1,z:0,sx:1.5,sy:1.5,sz:1.5,animation:'spin'},{id:'ball',name:'Orb',type:'sphere',color:'#53dac6',x:3,y:1,z:0,sx:1,sy:1,sz:1,animation:'bob'}],code:blankCode});
const clone=o=>JSON.parse(JSON.stringify(o));
let project=initial(),userId=null,selected=null,renderer,scene,camera,controls,transform,world,raycaster,mouse,animationId,playing=false,keys=new Set(),lastTime=0,meshes=new Map();
const storageKey=id=>'gemby.studio.'+id;
const number=(n,def,min,max)=>Number.isFinite(Number(n))?Math.min(max,Math.max(min,Number(n))):def;
function valid(raw){
  if(!raw||raw.version!==1||!Array.isArray(raw.objects)||raw.objects.length>100||typeof raw.code!=='string'||raw.code.length>200000)return null;
  const ids=new Set(),objects=[];
  for(const o of raw.objects){
    if(!o||typeof o.id!=='string'||!o.id||ids.has(o.id)||!['box','sphere','cylinder'].includes(o.type))return null;ids.add(o.id);
    objects.push({id:o.id.slice(0,80),name:String(o.name||'Object').slice(0,60),type:o.type,color:/^#[0-9a-f]{6}$/i.test(o.color)?o.color:'#a18cff',x:number(o.x,0,-100,100),y:number(o.y,0,-100,100),z:number(o.z,0,-100,100),sx:number(o.sx,1,.1,50),sy:number(o.sy,1,.1,50),sz:number(o.sz,1,.1,50),rx:number(o.rx,0,-360,360),ry:number(o.ry,0,-360,360),rz:number(o.rz,0,-360,360),animation:['none','spin','bob'].includes(o.animation)?o.animation:'none'});
  }
  return {version:1,objects,code:raw.code};
}
function save(){
  if(!userId)return;
  try{localStorage.setItem(storageKey(userId),JSON.stringify(project));el('studio-save-status').textContent='Saved on this device';}
  catch{el('studio-save-status').textContent='Could not save locally. Export your project.';}
}
function disposeWorld(){if(!world)return;world.traverse(o=>{if(o.geometry)o.geometry.dispose();if(o.material){(Array.isArray(o.material)?o.material:[o.material]).forEach(m=>m.dispose())}});scene.remove(world);}
function refreshScene(){
  if(!renderer)return;
  disposeWorld();world=new THREE.Group();meshes=new Map();
  for(const o of project.objects){
    const geometry=o.type==='sphere'?new THREE.SphereGeometry(.5,32,20):o.type==='cylinder'?new THREE.CylinderGeometry(.5,.5,1,32):new THREE.BoxGeometry(1,1,1);
    const material=new THREE.MeshStandardMaterial({color:o.color,roughness:.56,metalness:.1});
    const mesh=new THREE.Mesh(geometry,material);mesh.position.set(o.x,o.y,o.z);mesh.scale.set(o.sx,o.sy,o.sz);mesh.rotation.set(THREE.MathUtils.degToRad(o.rx||0),THREE.MathUtils.degToRad(o.ry||0),THREE.MathUtils.degToRad(o.rz||0));mesh.userData.id=o.id;world.add(mesh);meshes.set(o.id,mesh);
    if(o.id===selected){const outline=new THREE.LineSegments(new THREE.EdgesGeometry(geometry),new THREE.LineBasicMaterial({color:0xffffff}));mesh.add(outline);}
  }scene.add(world);if(transform){const selectedMesh=meshes.get(selected);if(selectedMesh&&!playing)transform.attach(selectedMesh);else transform.detach();}
}
function renderList(){
  const list=el('studio-objects');list.replaceChildren();
  if(!project.objects.length){list.textContent='No objects yet. Add a part above.';return;}
  project.objects.forEach(o=>{const b=document.createElement('button');b.type='button';b.className='studio-object'+(o.id===selected?' selected':'');b.textContent=(o.type==='sphere'?'●':o.type==='cylinder'?'⬤':'◇')+'  '+o.name;b.onclick=()=>{selected=o.id;renderList();renderProperties();refreshScene()};list.appendChild(b)});
}
function renderProperties(){
  const obj=project.objects.find(o=>o.id===selected);el('studio-no-selection').hidden=!!obj;el('studio-properties').hidden=!obj;if(!obj)return;
  for(const key of ['name','color','x','y','z','sx','sy','sz','rx','ry','rz','animation'])el('studio-'+key).value=obj[key]??0;
}
function update(){renderList();renderProperties();refreshScene();save()}
function resetTransforms(){for(const o of project.objects){const mesh=meshes.get(o.id);if(mesh){mesh.position.set(o.x,o.y,o.z);mesh.rotation.set(THREE.MathUtils.degToRad(o.rx||0),THREE.MathUtils.degToRad(o.ry||0),THREE.MathUtils.degToRad(o.rz||0))}}}
function setPlaying(v){playing=v;keys.clear();el('studio-play').textContent=v?'■ Stop':'▶ Play scene';el('studio-mode-note').textContent=v?'Playing: animations run. Use WASD or arrows to move the selected object.':'Edit mode · drag to orbit, scroll to zoom, click to select';if(!v)resetTransforms();if(transform){if(v)transform.detach();else if(meshes.has(selected))transform.attach(meshes.get(selected));}}
function setupRenderer(){
  if(renderer){resize();return}
  try{
    renderer=new THREE.WebGLRenderer({antialias:true,alpha:false});renderer.setPixelRatio(Math.min(devicePixelRatio||1,2));renderer.setClearColor(0x17162a);renderer.outputColorSpace=THREE.SRGBColorSpace;
    el('studio-viewport').appendChild(renderer.domElement);renderer.domElement.setAttribute('aria-label','3D scene viewport');renderer.domElement.tabIndex=0;
    scene=new THREE.Scene();camera=new THREE.PerspectiveCamera(45,1,.1,500);camera.position.set(15,12,17);controls=new OrbitControls(camera,renderer.domElement);controls.enableDamping=true;controls.target.set(0,0,0);controls.update();
    transform=new TransformControls(camera,renderer.domElement);scene.add(transform.getHelper());transform.addEventListener('dragging-changed',e=>{controls.enabled=!e.value});transform.addEventListener('objectChange',()=>{const o=project.objects.find(o=>o.id===selected),m=meshes.get(selected);if(!o||!m||playing)return;for(const k of ['x','y','z'])o[k]=number(m.position[k],o[k],-100,100);for(const [k,axis] of [['sx','x'],['sy','y'],['sz','z']])o[k]=number(m.scale[axis],o[k],.1,50);for(const [k,axis] of [['rx','x'],['ry','y'],['rz','z']])o[k]=Math.round(THREE.MathUtils.radToDeg(m.rotation[axis])*10)/10;renderProperties()});transform.addEventListener('mouseUp',()=>{save();refreshScene()});
    scene.add(new THREE.HemisphereLight(0xe8e4ff,0x47445c,2));const light=new THREE.DirectionalLight(0xffffff,2);light.position.set(8,15,10);scene.add(light);scene.add(new THREE.GridHelper(40,40,0x565174,0x343247));
    raycaster=new THREE.Raycaster();mouse=new THREE.Vector2();
    let down;renderer.domElement.addEventListener('pointerdown',e=>{down={x:e.clientX,y:e.clientY}});renderer.domElement.addEventListener('pointerup',e=>{if(playing||!down||Math.hypot(e.clientX-down.x,e.clientY-down.y)>5)return;const r=renderer.domElement.getBoundingClientRect();mouse.set((e.clientX-r.left)/r.width*2-1,-(e.clientY-r.top)/r.height*2+1);raycaster.setFromCamera(mouse,camera);const hit=raycaster.intersectObjects(world.children,false)[0];if(hit){selected=hit.object.userData.id;renderList();renderProperties();refreshScene()}});
    new ResizeObserver(resize).observe(el('studio-viewport'));resize();refreshScene();lastTime=performance.now();animationId=requestAnimationFrame(loop);
  }catch(e){el('studio-viewport-error').hidden=false;el('studio-viewport-error').textContent='3D preview needs WebGL. Try a browser with hardware acceleration enabled.';}
}
function resize(){if(!renderer)return;const v=el('studio-viewport');const w=v.clientWidth,h=v.clientHeight;if(w&&h){renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix()}}
function loop(now){
  animationId=requestAnimationFrame(loop);const dt=Math.min((now-lastTime)/1000,.05);lastTime=now;
  if(el('studio').hidden||!renderer)return;
  if(playing){for(const o of project.objects){const mesh=meshes.get(o.id);if(!mesh)continue;if(o.animation==='spin')mesh.rotation.y+=dt;if(o.animation==='bob')mesh.position.y=o.y+Math.sin(now/600)*.5;}
    const mesh=meshes.get(selected);if(mesh){const v=dt*4;mesh.position.x+=(keys.has('d')||keys.has('arrowright')?v:0)-(keys.has('a')||keys.has('arrowleft')?v:0);mesh.position.z+=(keys.has('s')||keys.has('arrowdown')?v:0)-(keys.has('w')||keys.has('arrowup')?v:0);}}
  controls.update();renderer.render(scene,camera);
}
function frameHTML(code){
  // Opaque sandbox origin and a restrictive CSP reduce exposure, but user code remains untrusted.
  const csp="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'";
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="'+csp+'">'+code;
}
function runCode(){const code=el('studio-code').value;if(code.length>200000){el('studio-code-status').textContent='Code exceeds the 200 KB limit.';return;}project.code=code;save();el('studio-frame').srcdoc=frameHTML(code);el('studio-code-status').textContent='Preview running in an isolated frame. Click inside to use keyboard controls.';}
function stopCode(){el('studio-frame').removeAttribute('srcdoc');el('studio-frame').src='about:blank';el('studio-code-status').textContent='Preview stopped.';}
function tab(tabName){el('studio-visual').hidden=tabName!=='visual';el('studio-code-workspace').hidden=tabName!=='code';el('studio-visual-tab').classList.toggle('selected',tabName==='visual');el('studio-code-tab').classList.toggle('selected',tabName==='code');el('studio-visual-tab').setAttribute('aria-selected',tabName==='visual');el('studio-code-tab').setAttribute('aria-selected',tabName==='code');if(tabName==='visual')requestAnimationFrame(resize);else setPlaying(false);}
function open(id){
  if(userId!==id){setPlaying(false);stopCode();userId=id;try{project=valid(JSON.parse(localStorage.getItem(storageKey(id))))||initial()}catch{project=initial()}selected=project.objects[0]?.id||null;el('studio-code').value=project.code;renderList();renderProperties();refreshScene();}
  el('studio').hidden=false;setupRenderer();requestAnimationFrame(resize);
}
function close(){setPlaying(false);stopCode();el('studio').hidden=true;}
function setCode(code){if(typeof code!=='string'||code.length>200000)return false;el('studio-code').value=code;project.code=code;save();tab('code');return true;}
function bind(){
  el('studio-visual-tab').onclick=()=>tab('visual');el('studio-code-tab').onclick=()=>tab('code');
  for(const type of ['box','sphere','cylinder'])el('studio-add-'+type).onclick=()=>{if(project.objects.length>=100){el('studio-save-status').textContent='Maximum 100 objects.';return}const o={id:crypto.randomUUID(),name:type[0].toUpperCase()+type.slice(1),type,color:'#a18cff',x:0,y:1,z:0,sx:1,sy:1,sz:1,animation:'none'};project.objects.push(o);selected=o.id;update()};
  for(const k of ['name','color','x','y','z','sx','sy','sz','rx','ry','rz','animation'])el('studio-'+k).onchange=()=>{const o=project.objects.find(o=>o.id===selected);if(!o)return;const v=el('studio-'+k).value;if(k==='name')o[k]=v.slice(0,60)||'Object';else if(['x','y','z'].includes(k))o[k]=number(v,o[k],-100,100);else if(['sx','sy','sz'].includes(k))o[k]=number(v,o[k],.1,50);else if(['rx','ry','rz'].includes(k))o[k]=number(v,o[k]||0,-360,360);else o[k]=v;update()};
  el('studio-delete').onclick=()=>{project.objects=project.objects.filter(o=>o.id!==selected);selected=project.objects[0]?.id||null;update()};
  el('studio-duplicate').onclick=()=>{const o=project.objects.find(o=>o.id===selected);if(!o||project.objects.length>=100)return;const copy={...o,id:crypto.randomUUID(),name:o.name+' copy',x:Math.min(100,o.x+1)};project.objects.push(copy);selected=copy.id;update()};
  for(const mode of ['translate','rotate','scale'])el('studio-tool-'+mode).onclick=()=>{if(!transform)return;transform.setMode(mode);for(const m of ['translate','rotate','scale'])el('studio-tool-'+m).classList.toggle('selected',m===mode)};
  el('studio-play').onclick=()=>setPlaying(!playing);
  window.addEventListener('keydown',e=>{if(playing&&document.activeElement===renderer?.domElement&&['w','a','s','d','arrowup','arrowdown','arrowleft','arrowright'].includes(e.key.toLowerCase())){keys.add(e.key.toLowerCase());e.preventDefault()}});
  window.addEventListener('keyup',e=>keys.delete(e.key.toLowerCase()));window.addEventListener('blur',()=>keys.clear());
  el('studio-run').onclick=runCode;el('studio-stop').onclick=stopCode;el('studio-code').oninput=()=>{const code=el('studio-code').value;if(code.length<=200000){project.code=code;save()}else el('studio-code-status').textContent='Code exceeds the 200 KB limit; not saved.'};
  el('studio-template-animation').onclick=()=>{if(confirm('Replace your current code with the animation starter?'))setCode(blankCode)};
  el('studio-template-game').onclick=()=>{if(confirm('Replace your current code with the game starter?'))setCode(gameCode)};
  el('studio-export').onclick=()=>{const blob=new Blob([JSON.stringify(project,null,2)],{type:'application/json'});const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download='gemby-studio-project.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)};
  el('studio-import').onchange=async e=>{const owner=userId;const file=e.target.files[0];e.target.value='';if(!file)return;if(file.size>300000){el('studio-save-status').textContent='Project file is too large.';return}try{const next=valid(JSON.parse(await file.text()));if(userId!==owner||el('studio').hidden)return;if(!next)throw new Error();if(!confirm('Replace the current local project?'))return;project=next;selected=project.objects[0]?.id||null;el('studio-code').value=project.code;stopCode();setPlaying(false);update()}catch{el('studio-save-status').textContent='Invalid project file.'}};
}
bind();window.GembyStudio={open,close,setCode,showCode:()=>tab('code')};

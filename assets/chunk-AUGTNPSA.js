import{a as A}from"./chunk-YI7GBVEP.js";import{a as N}from"./chunk-3MVIJ3A7.js";import{a as B,b as L,c as O,h as P,j as y,k,m as E,s as q}from"./chunk-UKQAVBBY.js";import"./chunk-476ZUILE.js";var F=class{constructor(){this.steady=null,this.out=null,this.reset()}reset(){this.fresh=!0,this.coverage=0,this.active=!1}add(t,e,i=.03){let s=t.length;(!this.steady||this.steady.length!==s)&&(this.steady=new Float32Array(s),this.out=new Uint8Array(s),this.fresh=!0);let{steady:a,out:n,fresh:h}=this,o=0;for(let l=0;l<s;l++){let u=t[l]-a[l],r=h?1:Math.min(1,.4+(u<0?-u:u)*.005),f=a[l]+=u*r;f>153&&o++,n[l]=f+.5}return this.fresh=!1,this.coverage=o/s,this.active=this.coverage>=(this.active?i*.6:i),this._clean(e,0,200,255),this._clean(e,56,256,0,Math.min(.006,i)),n}_clean(t,e,i,s,a=.006){let{out:n}=this,h=n.length,o=[],l=r=>{for(;r.up;)r.up.up&&(r.up=r.up.up),r=r.up;return r},u=0;for(let r=0;r<h;r+=t){let f=o.length;for(let m=r;m<r+t;m++){if(n[m]<e||n[m]>=i)continue;let d=m;for(;m<r+t&&n[m]>=e&&n[m]<i;)m++;let M={from:d,end:m,size:m-d,edge:d===r||m===r+t||r===0||r+t===h,up:null};for(o.push(M);u<f&&o[u].end<=d-t;)u++;for(let g=u;g<f&&o[g].from<m-t;g++){let p=l(o[g]),c=l(M);p!==c&&(c.up=p,p.size+=c.size,p.edge||=c.edge)}}u=f}for(let r of o){let f=l(r);!f.edge&&f.size<h*a&&n.fill(s,r.from,r.end)}}};var $=280,J=640,w=64,U=6,V=`
uniform sampler2D u_t;
uniform vec4 u_crop;
uniform vec2 u_size;
uniform int u_n;
out vec4 o;
void main() {
  vec3 sum = vec3(0.0);
  vec2 at = floor(gl_FragCoord.xy);
  for (int y = 0; y < u_n; y++)
    for (int x = 0; x < u_n; x++)
      sum += texture(u_t, u_crop.xy + (at + (vec2(x, y) + 0.5) / float(u_n)) / u_size * u_crop.zw).rgb;
  o = vec4(sum / float(u_n * u_n), 1.0);
}`,Z=`
uniform sampler2D u_t, u_mask;
uniform vec2 u_size;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size, d = 0.25 / u_size;
  vec3 c = texture(u_t, uv + d).rgb + texture(u_t, uv - d).rgb + texture(u_t, uv + vec2(d.x, -d.y)).rgb + texture(u_t, uv + vec2(-d.x, d.y)).rgb;
  o = vec4(dot(c, vec3(0.075, 0.147, 0.028)), texture(u_mask, uv).r, 0.0, 1.0);
}`,tt=`
uniform sampler2D u_then, u_now;
uniform float u_reach;
out vec4 o;
void main() {
  ivec2 size = textureSize(u_then, 0);
  ivec2 shift = ivec2(gl_FragCoord.xy) - int(u_reach);
  float sum = 0.0, weight = 1e-3;
  for (int y = 1; y < size.y; y += 2)
    for (int x = 1; x < size.x; x += 2) {
      vec2 a = texelFetch(u_then, ivec2(x, y), 0).rg;
      ivec2 q = ivec2(x, y) + shift;
      if (a.g < 0.3 || q.x < 0 || q.y < 0 || q.x >= size.x || q.y >= size.y) continue;
      float d = abs(a.r - texelFetch(u_now, q, 0).r);
      sum += a.g * min(d, 0.25);
      weight += a.g;
    }
  o = vec4(sum / weight + 0.0004 * length(vec2(shift)), 0.0, 0.0, 1.0);
}`,et=`
uniform sampler2D u_t;
out vec4 o;
void main() {
  ivec2 size = textureSize(u_t, 0), mid = size / 2, at = mid;
  float still = texelFetch(u_t, mid, 0).r, low = still;
  for (int y = 0; y < size.y; y++)
    for (int x = 0; x < size.x; x++) {
      float v = texelFetch(u_t, ivec2(x, y), 0).r;
      if (v < low) { low = v; at = ivec2(x, y); }
    }
  vec2 best = vec2(0.0);
  if (low < still * 0.85 - 0.0008) {
    ivec2 p = clamp(at, ivec2(1), size - 2);
    float c = texelFetch(u_t, p, 0).r;
    float l = texelFetch(u_t, p - ivec2(1, 0), 0).r, r = texelFetch(u_t, p + ivec2(1, 0), 0).r;
    float u = texelFetch(u_t, p - ivec2(0, 1), 0).r, d = texelFetch(u_t, p + ivec2(0, 1), 0).r;
    vec2 fine = vec2(l - r, u - d) * 0.5 / max(vec2(l + r, u + d) - 2.0 * c, vec2(1e-4));
    best = vec2(p - mid) + clamp(fine, -0.5, 0.5);
  }
  o = vec4(best, 0.0, 1.0);
}`,st=`
uniform sampler2D u_now, u_then, u_mask, u_shift;
uniform vec2 u_size, u_grid;
uniform float u_tiny;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  vec3 c = texture(u_now, uv).rgb;
  vec2 p = (uv - texelFetch(u_shift, ivec2(0), 0).rg / u_tiny) * u_grid;
  vec2 near = floor(p) + 0.5;
  float sum = 0.0, weight = 0.0;
  for (int y = -2; y <= 2; y++)
    for (int x = -2; x <= 2; x++) {
      vec2 q = near + vec2(x, y);
      vec2 d = q - p;
      vec3 e = texture(u_then, q / u_grid).rgb - c;
      float w = exp(-dot(d, d) * 0.28) * (exp(-dot(e, e) * 55.0) + 0.004);
      sum += w * texture(u_mask, q / u_grid).r;
      weight += w;
    }
  o = vec4(sum / weight, 0.0, 0.0, 1.0);
}`,it=`
uniform sampler2D u_t, u_matte;
uniform vec2 u_size, u_rim;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  vec3 c = texture(u_t, uv).rgb;
  float m = texture(u_matte, uv).r;
  // The rim around the subject still carries its colours, so it is left out as well.
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 0.785398;
    m = max(m, texture(u_matte, uv + vec2(cos(a), sin(a)) * u_rim).r);
  }
  float w = 1.0 - smoothstep(0.08, 0.45, m) * 0.998;
  o = vec4(c * c * w, w);
}`,rt=`
uniform sampler2D u_t;
uniform vec2 u_size;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size, d = 0.25 / u_size;
  o = 0.25 * (texture(u_t, uv + d) + texture(u_t, uv - d) + texture(u_t, uv + vec2(d.x, -d.y)) + texture(u_t, uv + vec2(-d.x, d.y)));
}`,at=`
uniform sampler2D u_t;
uniform vec2 u_size, u_dir;
uniform float u_sigma;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / u_size;
  float k = 0.5 / (u_sigma * u_sigma), weight = 1.0;
  vec4 sum = texture(u_t, uv);
  for (int i = 1; i <= 15; i++) {
    float x = float(i);
    if (x > u_sigma * 2.8) break;
    float w = exp(-x * x * k);
    sum += w * (texture(u_t, uv + x * u_dir) + texture(u_t, uv - x * u_dir));
    weight += 2.0 * w;
  }
  o = sum / weight;
}`,nt=`
uniform sampler2D u_t, u_matte, u_blur;
uniform vec2 u_size;
uniform float u_mirror, u_tone, u_mix;
out vec4 o;
void main() {
  vec2 uv = vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y) / u_size;
  if (u_mirror > 0.5) uv.x = 1.0 - uv.x;
  vec3 c = texture(u_t, uv).rgb;
  if (u_mix > 0.0) {
    vec4 b = texture(u_blur, uv);
    float a = smoothstep(0.3, 0.72, texture(u_matte, uv).r);
    c = mix(mix(c, sqrt(b.rgb / max(b.a, 1e-4)), u_mix), c, a);
  }
  if (u_tone != 1.0) c = pow(c, vec3(u_tone));
  // A soft background has fewer steps than the screen shows: break them up, or they turn into bands.
  float grain = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
  o = vec4(c + grain / 255.0, 1.0);
}`,S=class{constructor(t){this.canvas=t,this.settle=new F,this.gone=!1,this._build(),t.addEventListener("webglcontextlost",e=>{e.preventDefault(),this.gone=!0}),t.addEventListener("webglcontextrestored",()=>{try{this._build(),this.gone=!1}catch{}})}get lost(){return this.gone||this.g.lost}_build(){let t=this.g=new N(this.canvas),e={scale:V,pair:Z,match:tt,best:et,refine:st,behind:it,half:rt,blur:at,show:nt};this.p={};for(let i in e)this.p[i]=t.compile("live "+i,e[i]);this.reader=t.gl.createFramebuffer(),this._forget()}_forget(){this.then=null,this.mask=null,this.asked=null,this.pack=null,this.fence=null,this.tail=null,this.base=null,this.small=null,this.show=null,this.shown=0,this.depth=0}ready(){return this.g.ready()}get active(){return this.settle.active}get behind(){let{gl:t}=this.g;return this.tail?t.clientWaitSync(this.tail,0,0)===t.TIMEOUT_EXPIRED?!0:(t.deleteSync(this.tail),this.tail=null,!1):!1}render(t,e,i){let{g:s,p:a}=this,n=t.videoWidth,h=t.videoHeight,{w:o,h:l}=i.size;this.base&&(this.base.w!==o||this.base.h!==l)&&this.release(),s.resize(o,l);let u=s.upload(t,n,h);this.base||(this.base=s.texture(o,l,"rgba8")),s.pass(a.scale,this.base,{u_t:u,u_crop:[e.sx/n,e.sy/h,e.sw/n,e.sh/h],u_size:[o,l],u_n:K(Math.max(e.sw/o,e.sh/l))}),s.free(this.small);let r=this.small=s.texture(i.small.w,i.small.h,"rgba8");s.pass(a.scale,r,{u_t:this.base,u_crop:[0,0,1,1],u_size:[r.w,r.h],u_n:K(Math.max(o/r.w,l/r.h))});let f=this.settle.active&&this.mask?1:0,m=this.shown?Math.min(100,i.now-this.shown)/$:0;this.shown=i.now,this.depth=Math.max(0,Math.min(1,this.depth+(f?m:-m))),this.show={u_size:[o,l],u_mirror:i.mirror?1:0,u_tone:i.tone||1,u_mix:0,u_t:this.base,u_matte:this.base,u_blur:this.base},this.depth>0&&this.mask&&this._soften(o,l,i.sigma*this.depth*(2-this.depth)),s.pass(a.show,null,this.show),s.gl.deleteSync(this.tail),this.tail=s.gl.fenceSync(s.gl.SYNC_GPU_COMMANDS_COMPLETE,0),s.gl.flush()}_soften(t,e,i){let{g:s,p:a,base:n,small:h,then:o,mask:l}=this,u=[w,w],r=s.texture(w,w,"rg16f",!0),f=s.texture(w,w,"rg16f",!0);s.pass(a.pair,r,{u_t:o,u_mask:l,u_size:u}),s.pass(a.pair,f,{u_t:h,u_mask:l,u_size:u});let m=s.texture(U*2+1,U*2+1,"r16f",!0);s.pass(a.match,m,{u_then:r,u_now:f,u_reach:U});let d=s.texture(1,1,"rg16f",!0);s.pass(a.best,d,{u_t:m});let M=Math.min(1,J/Math.max(t,e)),g=s.texture(t*M,e*M,"r8");s.pass(a.refine,g,{u_now:n,u_then:o,u_mask:l,u_shift:d,u_size:[g.w,g.h],u_grid:[o.w,o.h],u_tiny:w});let p=Math.max(t,e)*.007,c=s.texture(t/2,e/2,"rgba16f"),z=i/2;s.pass(a.behind,c,{u_t:n,u_matte:g,u_size:[c.w,c.h],u_rim:[p/t,p/e]});let D=[r,f,m,d,g,c];for(;z>5&&Math.min(c.w,c.h)>24;){let v=s.texture(c.w/2,c.h/2,"rgba16f");s.pass(a.half,v,{u_t:c,u_size:[v.w,v.h]}),D.push(v),c=v,z/=2}if(z>.3){let v=s.texture(c.w,c.h,"rgba16f"),T=s.texture(c.w,c.h,"rgba16f");s.pass(a.blur,v,{u_t:c,u_size:[c.w,c.h],u_dir:[1/c.w,0],u_sigma:z}),s.pass(a.blur,T,{u_t:v,u_size:[c.w,c.h],u_dir:[0,1/c.h],u_sigma:z}),D.push(v,T),c=T}Object.assign(this.show,{u_matte:g,u_blur:c,u_mix:Math.min(1,i/2)}),s.free(...D)}redraw(){this.show&&this.base&&this.g.pass(this.p.show,null,this.show)}ask(){if(this.asked||!this.small)return!1;let{gl:t}=this.g,{t:e,w:i,h:s}=this.asked=this.small;return this.small=null,t.bindFramebuffer(t.FRAMEBUFFER,this.reader),t.framebufferTexture2D(t.FRAMEBUFFER,t.COLOR_ATTACHMENT0,t.TEXTURE_2D,e,0),this.pack=t.createBuffer(),t.bindBuffer(t.PIXEL_PACK_BUFFER,this.pack),t.bufferData(t.PIXEL_PACK_BUFFER,i*s*4,t.STREAM_READ),t.readPixels(0,0,i,s,t.RGBA,t.UNSIGNED_BYTE,0),t.bindBuffer(t.PIXEL_PACK_BUFFER,null),this.fence=t.fenceSync(t.SYNC_GPU_COMMANDS_COMPLETE,0),t.flush(),!0}take(t){let{gl:e}=this.g;if(!this.fence)return null;let i=e.clientWaitSync(this.fence,0,0);if(i===e.TIMEOUT_EXPIRED)return null;if(e.deleteSync(this.fence),this.fence=null,i===e.WAIT_FAILED)throw new Error("graphics context lost");let s=this.asked.w*this.asked.h*4,a=t&&t.length===s?t:new Uint8Array(s);return e.bindBuffer(e.PIXEL_PACK_BUFFER,this.pack),e.getBufferSubData(e.PIXEL_PACK_BUFFER,0,a),e.bindBuffer(e.PIXEL_PACK_BUFFER,null),e.deleteBuffer(this.pack),this.pack=null,a}answer(t){let{g:e}=this,i=this.asked;if(this.asked=null,!i)return;if(!t)return e.free(i);let s=this.settle.add(t.mask,t.w,t.enough),a=e.texture(t.w,t.h,"r8");e.data(a,s),e.free(this.then,this.mask),this.then=i,this.mask=a}forget(){this.settle.reset(),this.g.free(this.then,this.mask),this.then=this.mask=null,this.depth=0}rest(){this.lost||(this.g.trim(),this.g.dropInput(),this.show=null)}release(){if(this.settle.reset(),!this.lost){let{gl:t}=this.g;t.deleteSync(this.fence),t.deleteSync(this.tail),t.deleteBuffer(this.pack),this.g.reset()}this._forget()}},K=_=>Math.max(1,Math.min(4,Math.ceil(_/2-.1))),b=128,x=16;function G(_,t){let e=y(b,b),i=e.getContext("2d",{alpha:!1,willReadFrequently:!0});i.imageSmoothingQuality="high",i.drawImage(_,t.sx,t.sy,t.sw,t.sh,0,0,b,b);let{data:s}=i.getImageData(0,0,b,b);return k(e),s}function X(_,t,e){let i=new Float32Array(x*x),s=new Float32Array(x*x);for(let a=0,n=0;a<e;a++)for(let h=0;h<t;h++,n+=4){let o=Math.floor(a*x/e)*x+Math.floor(h*x/t);i[o]+=(.299*_[n]+.587*_[n+1]+.114*_[n+2])/255,s[o]++}return i.map((a,n)=>a/s[n])}function H(_,t,e,i,s=b){let a=X(_,t,e),n=X(i,s,s),h=0,o=0;a.forEach((u,r)=>{u<.06||u>.94||n[r]<.06||n[r]>.94||(h+=Math.log(u)*Math.log(n[r]),o+=Math.log(u)**2)});let l=o>1?L(h/o,.7,1.4):1;return Math.abs(l-1)<.03&&(l=1),{off:a.reduce((u,r,f)=>u+Math.abs(r**l-n[f]),0)/a.length,tone:l}}var I=class{constructor(t){if(this.canvas=t,this.ctx=t.getContext("2d"),!this.ctx)throw new Error("no 2D canvas");this.settle=new F,this.lost=!1,this.behind=!1,this.parts={},this.asked=!1}async ready(){}get active(){return this.settle.active}_part(t,e,i,s={}){e=Math.max(2,Math.round(e)),i=Math.max(2,Math.round(i));let a=this.parts[t]||=y(e,i);(a.width!==e||a.height!==i)&&(a.width=e,a.height=i);let n=a.getContext("2d",s);return n.imageSmoothingEnabled=!0,n.imageSmoothingQuality="medium",n}render(t,e,{size:i,small:s,sigma:a,mirror:n}){let{ctx:h,parts:o,canvas:l}=this,{w:u,h:r}=i;if((l.width!==u||l.height!==r)&&(l.width=u,l.height=r),this.small=s,this._part("base",u,r,{alpha:!1}).drawImage(t,e.sx,e.sy,e.sw,e.sh,0,0,u,r),h.save(),h.imageSmoothingEnabled=!0,h.imageSmoothingQuality="medium",n&&(h.translate(u,0),h.scale(-1,1)),h.globalCompositeOperation="copy",!this.settle.active||!o.mask)h.drawImage(o.base,0,0);else{let f=Math.max(1,Math.max(u,r)/320);this._part("s1",u/f,r/f,{alpha:!1}).drawImage(o.base,0,0,u/f,r/f);let m=Math.max(2,a*2);this._part("s2",u/m,r/m,{alpha:!1}).drawImage(o.s1,0,0,u/m,r/m);let d=o.s2;this._part("s3",d.width*4,d.height*4,{alpha:!1}).drawImage(d,0,0,d.width*4,d.height*4),h.drawImage(o.mask,0,0,u,r),h.globalCompositeOperation="source-in",h.drawImage(o.base,0,0),h.globalCompositeOperation="destination-over",h.drawImage(o.s3,0,0,u,r)}h.restore()}ask(){return this.asked||!this.parts.base?!1:(this.asked=!0,!0)}take(){let{w:t,h:e}=this.small,i=this._part("small",t,e,{willReadFrequently:!0,alpha:!1});return i.drawImage(this.parts.base,0,0,t,e),i.getImageData(0,0,t,e).data}answer(t){if(!this.asked||(this.asked=!1,!t))return;let e=this.settle.add(t.mask,t.w,t.enough),i=this._part("mask",t.w,t.h),s=i.createImageData(t.w,t.h);for(let a=0,n=3;a<e.length;a++,n+=4)s.data[n]=(e[a]-76)*2.5;i.putImageData(s,0,0)}redraw(){}forget(){this.settle.reset()}release(){this.settle.reset(),this.asked=!1;for(let t in this.parts)k(this.parts[t]);this.parts={}}};var ot=2,ht=3e3,ut=2e3,lt=3e3,W=2,C=0,Y=Promise.resolve(),R=new WeakMap;function j(_){let t=_.cloneNode(!1);return _.replaceWith(t),t}var Q=class _{static open(t,e={}){let i=Y.then(()=>_._open(t,e.source||A));return Y=i.catch(()=>{}),i}static async _open(t,e){let i=e.load?e.load():null;i&&i.catch(()=>{});let s=null,a="gpu";if(C<W)try{let n=B(t);s=R.get(n),s&&s.lost&&(s=null),s||(R.has(n)&&(n=j(n)),R.set(n,s=new S(n))),await P(s.ready(),1e4,"Preparing the graphics")}catch(n){C++,s=null,E("live blur: no WebGL2",n)}return s||(a="2d",s=new I(j(B(t))),R.set(s.canvas,null)),await i,new _(s,a,e)}constructor(t,e,i){this.engine=t,this.way=e,this.source=i,this.canvas=t.canvas,this.frames=0,this.missed=0,this.masks=0,this.cost=0,this.delay=0,this.tone=1,this.checked=e!=="gpu",this.closed=!1,this.born=performance.now(),this.memory=null,this.busy=!1,this.errors=0,this.lostAt=0,this.stuckAt=0,this.broken=!1,this.onBroken=null}get active(){return this.engine.active}use(t){this.source=t||A,this.errors=0,this.engine.forget()}draw(t,e,i,{mirror:s=!1,blur:a,patient:n=!1}){if(this.closed)return!1;let{engine:h}=this,o=performance.now();if(h.lost)return this.lostAt||=o,o-this.lostAt>(n?lt:0)&&this._broken("the graphics context was lost"),!1;if(this.lostAt=0,h.behind)return this.missed++,this.stuckAt||=o,o-this.stuckAt>ut&&this._broken("the graphics processor does not answer"),!1;this.stuckAt=0;let l={w:this.source.w||256,h:this.source.h||256};try{h.render(t,e,{size:i,small:l,mirror:s,tone:this.tone,sigma:Math.max(i.w,i.h)*a,now:o})}catch(r){return h.lost||this._broken(r),!1}(this.frames%ot===0||!this.masks)&&this._outline(t,e,l),this.frames++;let u=performance.now()-o;return this.cost=this.cost?this.cost*.9+u*.1:u,!0}async _outline(t,e,i){if(this.busy||!this.engine.ask())return;this.busy=!0;let{engine:s}=this,a=performance.now(),n=null;try{let h=this.checked?null:G(t,e),o=null;for(;;){if(this.closed||s.lost||!s.asked)return;if(o=s.take(this.memory))break;if(performance.now()-a>ht)throw new Error("the graphics processor does not answer");await O(3)}if(this.memory=null,h&&!this._agrees(o,i,h))return;let{source:l}=this,u=performance.now(),r=l.run(o,i.w,i.h);this.cost+=(performance.now()-u)*.1;let f=await P(r,1e4,"Finding the outline");if(l!==this.source)return;f.rgba&&(this.memory=new Uint8Array(f.rgba.buffer)),n=f,this.masks++,this.errors=0,this.delay=this.delay*.8+(performance.now()-a)*(this.masks>1?.2:1)}catch(h){if(this.closed||(E("live blur outline",h),++this.errors<3))return;this.source===A?this._broken("no outlines"):this.use(null)}finally{this.busy=!1,this.closed||s.answer(n)}}_agrees(t,e,i){this.checked=!0;let s=H(t,e.w,e.h,i);return this.tone=s.tone,E("live blur",{way:this.way,canvas:this.canvas.width+"x"+this.canvas.height,differs:+s.off.toFixed(3),tone:+s.tone.toFixed(3)}),s.off<.16?!0:(C=W,this._broken("the picture came out wrong"),!1)}_broken(t){this.closed||this.broken||(this.broken=!0,this.way==="gpu"&&C++,E("live blur stopped",t),this.onBroken&&this.onBroken(t))}rest(){!this.closed&&this.engine.rest&&this.engine.rest()}snapshot(){if(!this.frames||this.closed||this.engine.lost)return null;let t=y(this.canvas.width,this.canvas.height);try{return this.engine.redraw(),t.getContext("2d",{alpha:!1}).drawImage(this.canvas,0,0),t}catch(e){return E("live blur copy",e),k(t),null}}close(){if(this.closed)return;this.closed=!0;let t=(performance.now()-this.born)/1e3;if(this.way==="gpu"&&!this.broken&&this.frames>300&&(C=0),this.frames>30){let e=this.canvas.width+"x"+this.canvas.height;q("live",{way:this.way,size:e,fps:this.frames/t,page:this.cost.toFixed(1),outlines:this.masks/t,delay:this.delay,missed:this.missed})}this.engine.release(),this.canvas.width=this.canvas.height=2}};export{Q as LiveView};

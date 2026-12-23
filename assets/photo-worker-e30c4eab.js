(()=>{var Xt=`#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`,Yt=`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`,pt={r8:["R8","RED","UNSIGNED_BYTE",1],rg8:["RG8","RG","UNSIGNED_BYTE",2],rgba8:["RGBA8","RGBA","UNSIGNED_BYTE",4],r16f:["R16F","RED","HALF_FLOAT",2],rg16f:["RG16F","RG","HALF_FLOAT",4],rgba16f:["RGBA16F","RGBA","HALF_FLOAT",8]},z=e=>Object.assign(new Error(e),{fatal:!0}),G=class{constructor(o){let t=o.getContext("webgl2",{alpha:!1,antialias:!1,depth:!1,stencil:!1,powerPreference:"high-performance"});if(!t)throw new Error("no WebGL2");if(t.isContextLost())throw z("graphics context lost");if(!t.getExtension("EXT_color_buffer_float")&&!t.getExtension("EXT_color_buffer_half_float"))throw new Error("no half-float targets");this.gl=t,this.canvas=o,this.maxSize=t.getParameter(t.MAX_TEXTURE_SIZE),this.parallel=t.getExtension("KHR_parallel_shader_compile"),this.fbo=t.createFramebuffer(),t.bindVertexArray(t.createVertexArray()),t.disable(t.DITHER),t.blendFunc(t.ONE,t.ONE),t.pixelStorei(t.UNPACK_ALIGNMENT,1),t.pixelStorei(t.PACK_ALIGNMENT,1),this.programs=new Map,this.live=new Set,this.pool=new Map,this.bytes=0,this.peak=0,this.count=0}get lost(){return this.gl.isContextLost()}compile(o,t){let r=this.programs.get(o);if(r)return r;let s=this.gl,i=s.createProgram(),a=[[s.VERTEX_SHADER,Xt],[s.FRAGMENT_SHADER,Yt+t]].map(([n,u])=>{let l=s.createShader(n);return s.shaderSource(l,u),s.compileShader(l),s.attachShader(i,l),l});s.linkProgram(i);let c={key:o,program:i,shaders:a,uniforms:null};return this.programs.set(o,c),c}async ready(){let o=this.gl;for(let t of this.programs.values()){for(;this.parallel&&!t.uniforms&&!o.isContextLost()&&!o.getProgramParameter(t.program,this.parallel.COMPLETION_STATUS_KHR);)await mt(4);this._link(t)}}_link(o){if(o.uniforms)return;let t=this.gl,{program:r}=o;if(!t.getProgramParameter(r,t.LINK_STATUS))throw t.isContextLost()?z("graphics context lost"):new Error("shader "+o.key+": "+o.shaders.map(i=>t.getShaderInfoLog(i)).join(" ").trim()+t.getProgramInfoLog(r));o.shaders.forEach(i=>t.deleteShader(i)),o.uniforms={};let s=t.getProgramParameter(r,t.ACTIVE_UNIFORMS);for(let i=0;i<s;i++){let{name:a,type:c,size:n}=t.getActiveUniform(r,i);o.uniforms[a.replace("[0]","")]={at:t.getUniformLocation(r,a),type:c,list:n>1}}}texture(o,t,r,s=!1){let i=this.gl;o=Math.max(1,Math.round(o)),t=Math.max(1,Math.round(t));let a=o+"x"+t+r+s,c=this.pool.get(a),n=c&&c.pop();if(!n){let[u,,,l]=pt[r],f=i.createTexture();i.activeTexture(i.TEXTURE0),i.bindTexture(i.TEXTURE_2D,f),i.texStorage2D(i.TEXTURE_2D,1,i[u],o,t),this._sampling(s?i.NEAREST:i.LINEAR),this._attach(f),i.clearColor(0,0,0,0),i.clear(i.COLOR_BUFFER_BIT),n={t:f,w:o,h:t,format:r,key:a,bytes:o*t*l},this.bytes+=n.bytes,this.peak=Math.max(this.peak,this.bytes)}return this.live.add(n),n}_sampling(o){let t=this.gl;t.texParameteri(t.TEXTURE_2D,t.TEXTURE_MIN_FILTER,o),t.texParameteri(t.TEXTURE_2D,t.TEXTURE_MAG_FILTER,o),t.texParameteri(t.TEXTURE_2D,t.TEXTURE_WRAP_S,t.CLAMP_TO_EDGE),t.texParameteri(t.TEXTURE_2D,t.TEXTURE_WRAP_T,t.CLAMP_TO_EDGE)}_attach(o){let t=this.gl;t.bindFramebuffer(t.FRAMEBUFFER,this.fbo),t.framebufferTexture2D(t.FRAMEBUFFER,t.COLOR_ATTACHMENT0,t.TEXTURE_2D,o,0)}free(...o){for(let t of o)!t||!this.live.delete(t)||(this.pool.has(t.key)||this.pool.set(t.key,[]),this.pool.get(t.key).push(t))}trim(){for(let o of this.pool.values())for(let t of o)this.gl.deleteTexture(t.t),this.bytes-=t.bytes;this.pool.clear()}upload(o,t,r){let s=this.gl;this.input||(this.input={t:s.createTexture(),w:0,h:0,bytes:0});let i=this.input;return s.activeTexture(s.TEXTURE0),s.bindTexture(s.TEXTURE_2D,i.t),this._attach(i.t),this._attach(null),s.texImage2D(s.TEXTURE_2D,0,s.RGBA8,s.RGBA,s.UNSIGNED_BYTE,o),this._sampling(s.LINEAR),this.bytes+=t*r*4-i.bytes,this.peak=Math.max(this.peak,this.bytes),Object.assign(i,{w:t,h:r,bytes:t*r*4}),i}resize(o,t){let{canvas:r}=this;r.width===o&&r.height===t||(this.bytes+=(o*t-r.width*r.height)*4,this.peak=Math.max(this.peak,this.bytes),r.width=o,r.height=t)}dropInput(){this.input&&(this.gl.deleteTexture(this.input.t),this.bytes-=this.input.bytes,this.input=null)}data(o,t){let r=this.gl,[,s,i]=pt[o.format];r.activeTexture(r.TEXTURE0),r.bindTexture(r.TEXTURE_2D,o.t),r.texSubImage2D(r.TEXTURE_2D,0,0,0,o.w,o.h,r[s],r[i],t)}pass(o,t,r,s=!1){let i=this.gl;this._link(o),i.useProgram(o.program),t?this._attach(t.t):i.bindFramebuffer(i.FRAMEBUFFER,null),i.viewport(0,0,t?t.w:this.canvas.width,t?t.h:this.canvas.height);let a=0;for(let c in r){let n=o.uniforms[c],u=r[c];if(n)if(n.type===i.SAMPLER_2D)i.activeTexture(i.TEXTURE0+a),i.bindTexture(i.TEXTURE_2D,u.t),i.uniform1i(n.at,a++);else if(n.type===i.FLOAT)n.list?i.uniform1fv(n.at,u):i.uniform1f(n.at,u);else if(n.type===i.FLOAT_VEC2)i.uniform2fv(n.at,u);else if(n.type===i.FLOAT_VEC3)i.uniform3fv(n.at,u);else if(n.type===i.FLOAT_VEC4)i.uniform4fv(n.at,u);else if(n.type===i.INT)i.uniform1i(n.at,u);else throw new Error("uniform "+c)}s&&i.enable(i.BLEND),i.drawArrays(i.TRIANGLES,0,3),s&&i.disable(i.BLEND)}async done(o=8e3){let t=this.gl,r=t.fenceSync(t.SYNC_GPU_COMMANDS_COMPLETE,0);t.flush();let s=performance.now();try{for(;;){if(!r||t.isContextLost())throw z("graphics context lost");let i=t.clientWaitSync(r,0,0);if(i===t.ALREADY_SIGNALED||i===t.CONDITION_SATISFIED)return;if(i===t.WAIT_FAILED)throw z("graphics context lost");if(performance.now()-s>o)throw z("the graphics processor does not answer");await mt(2)}}finally{r&&t.deleteSync(r)}}async read(o){let t=this.gl,r=new Uint8Array(o.w*o.h*4),s=t.createBuffer();t.bindBuffer(t.PIXEL_PACK_BUFFER,s),t.bufferData(t.PIXEL_PACK_BUFFER,r.length,t.STREAM_READ),this._attach(o.t),t.readPixels(0,0,o.w,o.h,t.RGBA,t.UNSIGNED_BYTE,0),t.bindBuffer(t.PIXEL_PACK_BUFFER,null);try{return await this.done(),t.bindBuffer(t.PIXEL_PACK_BUFFER,s),t.getBufferSubData(t.PIXEL_PACK_BUFFER,0,r),t.bindBuffer(t.PIXEL_PACK_BUFFER,null),r}finally{t.deleteBuffer(s)}}async settled(){let o=this.gl,t=o.getError();if(t)throw z(t===o.OUT_OF_MEMORY?"out of graphics memory":"graphics error "+t);let r=this.count=this.count%255+1,s=this.texture(1,1,"rgba8",!0);this._attach(s.t),o.clearColor(r/255,0,0,1),o.clear(o.COLOR_BUFFER_BIT);let i=await this.read(s);if(this.free(s),i[0]!==r)throw new Error("the picture was not drawn")}reset(){this.free(...this.live),this.trim(),this.dropInput(),this.resize(1,1)}},mt=e=>new Promise(o=>setTimeout(o,e));var W=`
uniform float u_gamma;
vec3 seen(vec3 c) {
  if (u_gamma < 1.5) return c;
  vec3 l = u_gamma < 2.1 ? pow(max(c, 1e-4), vec3(1.961)) : mix(c / 4.5, pow((c + 0.099) / 1.099, vec3(1.0 / 0.45)), step(0.081, c));
  return mix(l * 12.92, 1.055 * pow(max(l, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l));
}`;function _t(e,o){if(o<1.5)return e;let t=o<2.1?e**1.961:e<.081?e/4.5:((e+.099)/1.099)**(1/.45);return t<.0031308?t*12.92:1.055*t**(1/2.4)-.055}var rt=`
uniform sampler2D u_t;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_t, 0)), p = gl_FragCoord.xy * 2.0;
  o = 0.25 * (textureLod(u_t, (p + vec2(-0.75, -0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, -0.75)) * px, 0.0)
            + textureLod(u_t, (p + vec2(-0.75, 0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, 0.75)) * px, 0.0));
}`,q=`
vec4 up(sampler2D t, vec2 p) { return textureLod(t, p * 0.5 / vec2(textureSize(t, 0)), 0.0); }`,Wt=q+`
uniform sampler2D u_y, u_c;
out vec4 o;
void main() { o = vec4(texelFetch(u_y, ivec2(gl_FragCoord.xy), 0).r / max(up(u_c, gl_FragCoord.xy).b, 0.01), 0.0, 0.0, 1.0); }`,qt=`
uniform sampler2D u_c;
out vec4 o;
void main() { vec4 c = texelFetch(u_c, ivec2(gl_FragCoord.xy), 0); o = vec4(c.rg / max(c.b, 0.01) - 0.50196, 0.0, 1.0); }`,Vt=q+`
uniform sampler2D u_fine, u_coarse;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy) * 2, last = textureSize(u_fine, 0) - 1;
  vec4 s = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    ivec2 p = clamp(c + ivec2(i % 4 - 1, i / 4 - 1), ivec2(0), last);
    vec4 b = texelFetch(u_fine, p, 0) - up(u_coarse, vec2(p) + 0.5);
    s += b * b;
  }
  o = s * 62.5;
}`,st=q+`
uniform sampler2D u_energy, u_sum;
uniform vec4 u_noise[8];
uniform vec2 u_size; // of the band
uniform float u_kill;
uniform int u_band;
float noise(float y) {
  float k = clamp(y * 8.0 - 0.5, 0.0, 7.0);
  int i = int(k);
  float n = mix(u_noise[i], u_noise[min(i + 1, 7)], fract(k))[u_band];
  return n * n * 1000.0;
}
float keep(float y, vec2 p) {
  vec2 e = up(u_energy, p).rg;
  float s = max(e.r, e.g), n = u_kill * noise(y) / max(textureLod(u_sum, p / u_size, 0.0).b, 1.0);
  return max(s - n, 0.0) / max(s, 1e-6);
}`,xt=`
uniform float u_boost, u_limit, u_rest;
float refine(float b, float k) { float r = b / u_limit; return b * (mix(u_rest, 1.0, k) + u_boost * k * k / (1.0 + r * r)); }`,Kt=st+xt+`
uniform sampler2D u_fine, u_coarse, u_done;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float base = up(u_coarse, p).r;
  o = vec4(up(u_done, p).r + refine(texelFetch(u_fine, ivec2(p), 0).r - base, keep(base, p)), 0.0, 0.0, 1.0);
}`,$t=st+`
uniform sampler2D u_fine, u_coarse, u_done, u_luma;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  o = vec4(up(u_done, p).rg + (texelFetch(u_fine, ivec2(p), 0).rg - up(u_coarse, p).rg) * keep(textureLod(u_luma, p / u_size, 0.0).r, p), 0.0, 1.0);
}`,Jt=q+`
uniform sampler2D u_fine, u_coarse; uniform float u_block;
out vec4 o;
void main() {
  ivec2 last = textureSize(u_fine, 0) - 1;
  float s = 0.0;
  for (int i = 0; i < 64; i++) {
    ivec2 p = min(ivec2((floor(gl_FragCoord.xy) + vec2(i % 8, i / 8) / 8.0) * u_block), last);
    vec4 d = abs(texelFetch(u_fine, p, 0) - up(u_coarse, vec2(p) + 0.5));
    s += max(d.r, d.g);
  }
  o = vec4(sqrt(min(1.0, s / 8.0)), 0.0, 0.0, 1.0);
}`,Qt=`
uniform sampler2D u_t; uniform vec2 u_size;
out vec4 o;
void main() { o = vec4(textureLod(u_t, gl_FragCoord.xy / u_size, 0.0).r, 0.0, 0.0, 1.0); }`,vt=`
uniform float u_mirror, u_height, u_width;
uniform vec4 u_m0, u_m1, u_m2; // colour filter by rows, offsets in 0..1
out vec4 o;
vec2 place() { return vec2(u_mirror > 0.5 ? u_width - gl_FragCoord.x : gl_FragCoord.x, u_height - gl_FragCoord.y); }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void put(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  o = vec4(vec3(dot(u_m0.rgb, c) + u_m0.a, dot(u_m1.rgb, c) + u_m1.a, dot(u_m2.rgb, c) + u_m2.a) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`,Zt=st+xt+vt+`
uniform sampler2D u_fine, u_coarse, u_done, u_chroma, u_map;
uniform float u_black, u_colour, u_knee;
// Black point with a soft toe: the darkest tones of the picture become black, nothing is cut off.
float toe(float y) { return y * y * (1.0 + u_black) / (y + u_black + 1e-5); }
void main() {
  vec2 p = place();
  float base = up(u_coarse, p).r, low = up(u_done, p).r;
  float raw = max(low + refine(texelFetch(u_fine, ivec2(p), 0).r - base, keep(base, p)), 0.0), y = toe(raw);
  low = toe(max(low, 0.0));
  // light added here, in stops: a linear function of the local brightness (guided filter)
  vec2 m = textureLod(u_map, p / u_size, 0.0).rg;
  float top = exp2(clamp(m.r * low + m.g, -1.0, 2.5)), z = y * top;
  if (z > u_knee && top > 1.0) {
    // Soft shoulder: everything up to white finds room above the knee, and white stays white.
    float t = min((z - u_knee) / (top - u_knee), 1.0), s = (top - u_knee) / max(1.0 - u_knee, 1e-3);
    z = u_knee + (1.0 - u_knee) * t * s / (1.0 + (s - 1.0) * t);
  }
  vec2 c = up(u_chroma, p).rg * mix(1.0, z / max(raw, 1e-3), 0.85) * u_colour;
  put(vec3(z + 1.402 * c.y, z - 0.344136 * c.x - 0.714136 * c.y, z + 1.772 * c.x));
}`,jt=W+vt+`
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
void main() { put(seen(textureLod(u_src, (place() + u_origin) / u_srcSize, 0.0).rgb)); }`,te=`
uniform sampler2D u_t; uniform vec2 u_size;
out vec4 o;
void main() {
  vec3 s = vec3(0.0);
  for (int i = 0; i < 64; i++) s += textureLod(u_t, (floor(gl_FragCoord.xy) + (vec2(i % 8, i / 8) + 0.5) / 8.0) / u_size, 0.0).rgb;
  o = vec4(s / 64.0, 1.0);
}`;function R(e){let o={resolveY:Wt,resolveC:qt,down:rt,energy:Vt,upY:Kt,upC:$t,band:Jt,small:Qt,final:Zt,plain:jt,mean:te},t={};for(let r in o)t[r]=e.compile(r,o[r]);return t}var A=e=>e+1>>1;function X(e,o,t,r){let s=[t];for(let i=0;i<r;i++){let a=e.texture(A(s[i].w),A(s[i].h),t.format);e.pass(o.down,a,{u_t:s[i]}),s.push(a)}return s}var et=class{constructor(o,t,r){this.w=t,this.h=r,this.y=new Float32Array(t*r);for(let s=0;s<this.y.length;s++)this.y[s]=o[s*4]/255}at(o,t){return this.y[Math.min(this.h-1,Math.floor(t*this.h))*this.w+Math.min(this.w-1,Math.floor(o*this.w))]}};async function ot(e,o,t,{w:r,h:s}=t){let i=e.texture(r,s,"rgba8",!0);e.pass(o,i,{u_t:t,u_size:[r,s]});let a=await e.read(i);return e.free(i),new et(a,r,s)}function V(e,o){for(let t=0;t<e[0].length;t++){let r=e.map((s,i)=>[i,s[t]]).filter(s=>Number.isFinite(s[1]));e.forEach((s,i)=>{Number.isFinite(s[t])||(s[t]=r.length?r.reduce((a,c)=>Math.abs(c[0]-i)<Math.abs(a[0]-i)?c:a)[1]:o)})}return e}async function Y(e,o,t,r,s,i,a=null){let c=Array.from({length:8},()=>new Array(4).fill(NaN)),n=[];for(let u=0;u<4;u++){let l=u===0?16:8,f=e.texture(t[u].w/l,t[u].h/l,"rgba8",!0);e.pass(o.band,f,{u_fine:t[u],u_coarse:t[u+1],u_block:l}),n.push(f)}for(let u=0;u<4;u++){let{w:l,h:f}=n[u],m=await e.read(n[u]),x=Array.from({length:8},()=>[]),d=new Array(8).fill(0);for(let p=0;p<f;p++)for(let v=0;v<l;v++){let g=r.at((v+.5)/l,(p+.5)/f);if(!(g>.01&&g<.985))continue;let _=Math.min(7,Math.floor(g*8));a&&a.at((v+.5)/l,(p+.5)/f)<.5?d[_]++:x[_].push(m[(p*l+v)*4])}x.forEach((p,v)=>{if(d[v]>=12&&(p.length<12||d[v]>9*p.length)&&(c[v][u]=-1),p.length<12||c[v][u]<0)return;p.sort((_,w)=>_-w);let g=p[Math.floor(p.length*s)]/255;c[v][u]=g*g/8*1.2533*i})}return e.free(...n),V(c,a?NaN:0)}async function gt(e,o,t,r,s){let i=R(e),a=await ot(e,i.small,r),c=await ot(e,i.mean,s,r),n=X(e,i,o,4),u=X(e,i,t,4),l={y:await Y(e,i,n,a,.4,Math.SQRT1_2,c),c:await Y(e,i,u,a,.4,Math.SQRT1_2,c)};e.free(...n,...u);let[f]=V(l.y.map(([m])=>[m<0?NaN:m]),NaN)[3];return f>=0?{...l,grain:f}:null}var ee={y:[.075,.035,.016,.009],c:[.05,.04,.03,.02]};function oe(e,o,t){let r=Math.sqrt(t),s=i=>o[i].map((a,c)=>a.map((n,u)=>{let l=e?e[i][c][u]:NaN;return l>=0?Math.min(Math.max(l,n*r),l*1.5):Math.min(n,ee[i][u])}));return{y:s("y"),c:s("c")}}function k(e,o,t,r){let s=2*r+1,i=new Float32Array(o*t),a=new Float32Array(o*t);for(let c=0;c<t;c++){let n=c*o,u=0;for(let l=-r;l<=r;l++)u+=e[n+Math.max(0,Math.min(o-1,l))];for(let l=0;l<o;l++)i[n+l]=u/s,u+=e[n+Math.min(o-1,l+r+1)]-e[n+Math.max(0,l-r)]}for(let c=0;c<o;c++){let n=0;for(let u=-r;u<=r;u++)n+=i[Math.max(0,Math.min(t-1,u))*o+c];for(let u=0;u<t;u++)a[u*o+c]=n/s,n+=i[Math.min(t-1,u+r+1)*o+c]-i[Math.max(0,u-r)*o+c]}return a}function re({w:e,h:o,y:t},r){let s=e*o,i=Math.min(r.black,Math.max(0,Float32Array.from(t).sort()[Math.floor(.004*s)]-.008)),a=t.map(y=>y*y*(1+i)/(y+i+1e-5)),c=Float32Array.from(a).sort(),n=y=>c[Math.min(s-1,Math.floor(y*s))],u=.5*(a.reduce((y,b)=>y+b,0)/s+n(.5)),l=.92/Math.max(n(.99),.05),f=Math.max(1,Math.min(r.most,1+(Math.min(l,r.target/Math.max(u,.01))-1)*.8)),m=Math.max(0,1-n(.1)*f/.3),x=r.lift*(.35+.65*m),d=new Float32Array(s);for(let y=0;y<s;y++){let b=Math.min(1,a[y]*f);d[y]=Math.log2(f*(1+x*(1-b)**3)*(1-r.hold*.43*Math.max(0,b-.72)))}let p=Math.max(2,Math.round(Math.max(e,o)/24)),v=(y,b)=>y.map((Ht,Gt)=>Ht*b[Gt]),g=k(a,e,o,p),_=k(d,e,o,p),w=k(v(a,a),e,o,p),E=k(v(a,d),e,o,p),M=g.map((y,b)=>(E[b]-y*_[b])/(w[b]-y*y+.012)),F=_.map((y,b)=>y-M[b]*g[b]),H=k(M,e,o,p),Ot=k(F,e,o,p),j=new Uint16Array(s*2);for(let y=0;y<s;y++)j[y*2]=dt(H[y]),j[y*2+1]=dt(Ot[y]);return{map:j,w:e,h:o,gain:f,lift:x,black:i}}var yt=new Float32Array(1),tt=new Uint32Array(yt.buffer);function dt(e){yt[0]=e;let o=tt[0]>>>16&32768,t=(tt[0]>>>23&255)-112,r=tt[0]&8388607;return t<=0?t<-10?o:o|(r|8388608)>>14-t:t>=31?o|31743:o|t<<10|r>>13}var U={photo:{kill:[1.2,1.2,1.2,1],boost:[.4,.25,.08,0],limit:.07,rest:[.3,.25,.15,.1],killC:[1.4,1.4,1.4,1.2],colour:1,knee:.86,tone:{lift:.32,target:.4,most:1.35,hold:0,black:.03}},night:{kill:[1.3,1.3,1.3,1.1],boost:[.45,.3,.1,0],limit:.07,rest:[.3,.25,.15,.1],killC:[1.6,1.6,1.6,1.4],colour:1,knee:.84,tone:{lift:1.1,target:.38,most:3.2,hold:0,black:.03}},plain:{kill:[1.2,1.2,1.2,1],boost:[0,0,0,0],limit:.07,rest:[.3,.25,.15,.1],killC:[1.4,1.4,1.4,1.2],colour:1,knee:1,tone:null}},se=[1,0,0,0,0,1,0,0,0,0,1,0],wt=(e,o,t)=>{let r=e.matrix||se;return{u_mirror:e.mirror?1:0,u_width:o,u_height:t,u_m0:[r[0],r[1],r[2],r[3]/255],u_m1:[r[4],r[5],r[6],r[7]/255],u_m2:[r[8],r[9],r[10],r[11]/255]}};function Et(e,o,{w:t,h:r,rect:s,gamma:i=1,matrix:a,mirror:c}){let n=R(e);e.resize(s.w,s.h),e.pass(n.plain,null,{u_src:e.upload(o,t,r),u_origin:[s.x,s.y],u_srcSize:[t,r],u_gamma:i,...wt({matrix:a,mirror:c},s.w,s.h)})}async function it(e,o,t={}){let r=R(e),s=t.look||U.photo,{W:i,H:a}=o,c=e.texture(i,a,"r16f"),n=e.texture(i/2,a/2,"rg16f");e.pass(r.resolveY,c,{u_y:o.y,u_c:o.c}),e.pass(r.resolveC,n,{u_c:o.c}),e.free(o.y);let u=X(e,r,c,5),l=X(e,r,n,4),f=await ot(e,r.small,u[5]),m={y:await Y(e,r,u,f,.12,1),c:await Y(e,r,l,f,.12,1)};t.check&&t.check();let x=oe(o.bands,m,o.frames),d=re(f,s.tone||{lift:0,target:0,most:1,hold:0,black:0}),p=e.texture(d.w,d.h,"rg16f");e.data(p,d.map);let v=l[4];for(let _=3;_>=0;_--){let{w,h:E}=l[_],M=e.texture(A(w),A(E),"rg16f"),F=e.texture(w,E,"rg16f");e.pass(r.energy,M,{u_fine:l[_],u_coarse:l[_+1]}),e.pass(r.upC,F,{u_fine:l[_],u_coarse:l[_+1],u_done:v,u_energy:M,u_sum:o.c,u_luma:u[_+2],u_noise:x.c.flat(),u_kill:s.killC[_],u_band:_,u_size:[w,E]}),e.free(M,v),v=F}e.free(...l);let g=u[4];for(let _=3;_>=0;_--){let{w,h:E}=u[_],M=e.texture(A(w),A(E),"r16f");e.pass(r.energy,M,{u_fine:u[_],u_coarse:u[_+1]});let F={u_fine:u[_],u_coarse:u[_+1],u_done:g,u_energy:M,u_sum:o.c,u_noise:x.y.flat(),u_kill:s.kill[_],u_boost:s.boost[_],u_limit:s.limit,u_rest:s.rest[_],u_band:_,u_size:[w,E]};if(_>0){let H=e.texture(w,E,"r16f");e.pass(r.upY,H,F),g!==u[4]&&e.free(g),g=H}else e.resize(i,a),e.pass(r.final,null,{...F,u_chroma:v,u_map:p,u_black:d.black,u_colour:s.colour,u_knee:s.knee,...wt(t,i,a)}),e.free(...u,g,v,p,o.c),t.show&&t.show(e.canvas);e.free(M)}return{gain:d.gain,lift:d.lift,black:d.black,noise:x}}var ie=W+`
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
out vec4 o;
void main() {
  vec3 c = seen(textureLod(u_src, (gl_FragCoord.xy + u_origin) / u_srcSize, 0.0).rgb);
  o = vec4(dot(c, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0);
}`,ne=W+`
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
out vec4 o;
void main() {
  vec3 c = seen(textureLod(u_src, (gl_FragCoord.xy * 2.0 + u_origin) / u_srcSize, 0.0).rgb); // mean of 2x2 pixels
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  o = vec4((c.b - y) / 1.772 + 0.50196, (c.r - y) / 1.402 + 0.50196, 0.0, 1.0);
}`,ae=`
uniform sampler2D u_half;
out vec4 o;
void main() {
  ivec2 size = textureSize(u_half, 0);
  vec2 cell = vec2(size) / 16.0, start = floor(gl_FragCoord.xy) * cell;
  float s = 0.0;
  for (int i = 0; i < 256; i++) {
    ivec2 p = clamp(ivec2(start + (vec2(i % 16, i / 16) + 0.5) * cell / 16.0), ivec2(2), size - 3);
    float a = texelFetch(u_half, p + ivec2(1, 0), 0).r - texelFetch(u_half, p - ivec2(1, 0), 0).r;
    float b = texelFetch(u_half, p + ivec2(0, 1), 0).r - texelFetch(u_half, p - ivec2(0, 1), 0).r;
    s += min(a * a + b * b, 0.1);
  }
  o = vec4(sqrt(min(1.0, s / 256.0 * 16.0)), 0.0, 0.0, 1.0);
}`,ce=({radius:e,half:o,step:t})=>`
#define R ${e}
#define N ${2*e+1}
#define HALF ${o}
uniform sampler2D u_ref, u_cur, u_prev;
uniform float u_scale;  // full-size pixels per pixel of this level
uniform float u_stride; // distance between tiles in full-size pixels
uniform vec2 u_prevUv;  // full-size position -> coordinate in u_prev
uniform float u_known, u_stay;
out vec4 o;
void main() {
  ivec2 last = textureSize(u_ref, 0) - 1;
  vec2 centre = gl_FragCoord.xy * u_stride;
  vec2 start = u_known * textureLod(u_prev, centre * u_prevUv, 0.0).xy / u_scale;
  ivec2 base = ivec2(floor(start + 0.5)), c = ivec2(floor(centre / u_scale));
  float cost[N * N];
  for (int i = 0; i < N * N; i++) cost[i] = 0.0;
  for (int y = -HALF; y < HALF; y++) {
    for (int x = -HALF; x < HALF; x++) {
      ivec2 p = clamp(c + ivec2(x, y) * ${t}, ivec2(0), last);
      float r = texelFetch(u_ref, p, 0).r;
      for (int i = 0; i < N * N; i++) {
        float d = texelFetch(u_cur, clamp(p + base + ivec2(i % N - R, i / N - R), ivec2(0), last), 0).r - r;
        cost[i] += d * d;
      }
    }
  }
  float low = 1e9;
  int best = 0;
  for (int i = 0; i < N * N; i++) {
    vec2 d = vec2(base + ivec2(i % N - R, i / N - R)) - start;
    cost[i] = cost[i] / float(4 * HALF * HALF) + u_stay * dot(d, d); // without texture, trust the coarser level
    if (cost[i] < low) { low = cost[i]; best = i; }
  }
  int bx = best % N, by = best / N;
  vec2 sub = vec2(0.0);
  if (bx > 0 && by > 0 && bx < N - 1 && by < N - 1) {
    // around its minimum the squared difference is a paraboloid: solve for the exact position
    float l = cost[best - 1], r = cost[best + 1], u = cost[best - N], d = cost[best + N];
    float fxy = (cost[best + N + 1] - cost[best - N + 1] - cost[best + N - 1] + cost[best - N - 1]) * 0.25;
    float fxx = l - 2.0 * low + r, fyy = u - 2.0 * low + d, fx = (r - l) * 0.5, fy = (d - u) * 0.5;
    float det = fxx * fyy - fxy * fxy;
    if (det > 1e-12 && fxx > 0.0 && fyy > 0.0) sub = clamp(-vec2(fyy * fx - fxy * fy, fxx * fy - fxy * fx) / det, -0.6, 0.6);
  }
  o = vec4((vec2(base + ivec2(bx - R, by - R)) + sub) * u_scale, 0.0, 1.0);
}`,ue=`
uniform sampler2D u_ref, u_cur, u_prev;
uniform float u_scale, u_stride, u_calm;
uniform vec2 u_prevUv;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_ref, 0)), centre = gl_FragCoord.xy * u_stride;
  vec2 d0 = textureLod(u_prev, centre * u_prevUv, 0.0).xy / u_scale, d = d0, c = floor(centre / u_scale) + 0.5;
  for (int round = 0; round < 2; round++) {
    vec3 m = vec3(u_calm, 0.0, u_calm);
    vec2 r = vec2(0.0);
    for (int i = 0; i < 128; i++) {
      int y = i / 8;
      vec2 p = c + vec2(float(i % 8) * 4.0 - 15.0 + float(y % 2) * 2.0, float(y) * 2.0 - 15.0);
      vec2 g = 0.5 * vec2(textureLod(u_ref, (p + vec2(1.0, 0.0)) * px, 0.0).r - textureLod(u_ref, (p - vec2(1.0, 0.0)) * px, 0.0).r,
                          textureLod(u_ref, (p + vec2(0.0, 1.0)) * px, 0.0).r - textureLod(u_ref, (p - vec2(0.0, 1.0)) * px, 0.0).r);
      float t = textureLod(u_cur, (p + d) * px, 0.0).r - textureLod(u_ref, p * px, 0.0).r;
      m += vec3(g.x * g.x, g.x * g.y, g.y * g.y);
      r += g * t;
    }
    d -= vec2(m.z * r.x - m.y * r.y, m.x * r.y - m.y * r.x) / max(m.x * m.z - m.y * m.y, 1e-12);
    d = clamp(d, d0 - 2.0, d0 + 2.0);
  }
  o = vec4(d * u_scale, 0.0, 1.0);
}`,le=`
uniform sampler2D u_flow;
out vec4 o;
#define S(a, b) { vec2 t = min(a, b); b = max(a, b); a = t; }
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_flow, 0) - 1;
  vec2 v[9];
  for (int i = 0; i < 9; i++) v[i] = texelFetch(u_flow, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).xy;
  S(v[1], v[2]) S(v[4], v[5]) S(v[7], v[8]) S(v[0], v[1]) S(v[3], v[4]) S(v[6], v[7]) S(v[1], v[2]) S(v[4], v[5]) S(v[7], v[8])
  S(v[0], v[3]) S(v[5], v[8]) S(v[4], v[7]) S(v[3], v[6]) S(v[1], v[4]) S(v[2], v[5]) S(v[4], v[7]) S(v[4], v[2]) S(v[6], v[4]) S(v[4], v[2])
  o = vec4(v[4], 0.0, 1.0);
}`,fe=`
uniform sampler2D u_ref, u_cur, u_flow;
uniform vec2 u_size, u_flowUv;
out vec4 o;
void main() {
  float s = 0.0, n = 0.0;
  for (int i = 0; i < 256; i++) {
    vec2 p = (floor(gl_FragCoord.xy) + (vec2(i % 16, i / 16) + 0.5) / 16.0) * 0.25 * u_size;
    float d = textureLod(u_ref, p / u_size, 0.0).r - textureLod(u_cur, (p + textureLod(u_flow, p * u_flowUv, 0.0).xy) / u_size, 0.0).r;
    float w = max(0.0, 1.0 - d * d * 400.0);
    s += w * d; n += w;
  }
  o = vec4(clamp(s / max(n, 32.0), -0.04, 0.04), 0.0, 0.0, 1.0);
}`,D=`
uniform sampler2D u_flow; uniform vec2 u_size, u_flowUv;
vec2 moved(vec2 p) { return p + textureLod(u_flow, p * u_flowUv, 0.0).xy; }`,he=D+`
uniform sampler2D u_ref, u_cur, u_refC, u_curC, u_drift;
out vec4 o;
float tent(sampler2D t, vec2 p) {
  return 0.25 * (textureLod(t, (p + vec2(-1.0, -1.0)) / u_size, 0.0).r + textureLod(t, (p + vec2(1.0, -1.0)) / u_size, 0.0).r
               + textureLod(t, (p + vec2(-1.0, 1.0)) / u_size, 0.0).r + textureLod(t, (p + vec2(1.0, 1.0)) / u_size, 0.0).r);
}
void main() {
  vec2 p = gl_FragCoord.xy * 2.0, q = moved(p);
  float r = tent(u_ref, p);
  float dy = tent(u_cur, q) + textureLod(u_drift, p / u_size, 0.0).r - r;
  vec2 dc = textureLod(u_curC, q / u_size, 0.0).rg - textureLod(u_refC, p / u_size, 0.0).rg;
  o = vec4(clamp(0.50196 + 4.0 * vec3(dy, dc), 0.0, 1.0), r);
}`,pe=`
uniform sampler2D u_diff, u_wide;
out vec4 o;
void main() {
  vec2 b = floor(gl_FragCoord.xy) * 8.0, size = vec2(textureSize(u_diff, 0));
  vec4 s = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    vec2 uv = (b + vec2(i % 4, i / 4) * 2.0 + 0.5) / size;
    vec4 a = textureLod(u_diff, uv, 0.0);
    s += vec4(abs(a.r - 0.50196), abs(textureLod(u_wide, uv, 0.0).r - 0.50196), max(abs(a.g - 0.50196), abs(a.b - 0.50196)), a.a);
  }
  s /= 16.0;
  o = vec4(sqrt(s.rgb * 2.0), s.a); // the root gives small differences finer steps
}`,me=D+`
uniform sampler2D u_diff, u_wide;
uniform vec4 u_sigma[${8}]; // noise per brightness step: fine, coarse, colour
uniform vec2 u_range;
out vec4 o;
void main() {
  vec2 size = vec2(textureSize(u_diff, 0)), uv = gl_FragCoord.xy / size, px = 1.0 / size;
  vec4 a = textureLod(u_diff, uv, 0.0);
  float k = clamp(a.a * ${8}.0 - 0.5, 0.0, ${7}.0);
  int i = int(k);
  vec4 s = mix(u_sigma[i], u_sigma[min(i + 1, ${7})], fract(k));
  // A small misalignment on an edge is not motion: allow for it.
  float gx = textureLod(u_diff, uv + vec2(px.x, 0.0), 0.0).a - textureLod(u_diff, uv - vec2(px.x, 0.0), 0.0).a;
  float gy = textureLod(u_diff, uv + vec2(0.0, px.y), 0.0).a - textureLod(u_diff, uv - vec2(0.0, px.y), 0.0).a;
  float edge = 0.0036 * (gx * gx + gy * gy);
  vec3 d = 0.25 * abs(vec3(a.r, textureLod(u_wide, uv, 0.0).r, 0.50196 + max(abs(a.g - 0.50196), abs(a.b - 0.50196))) - 0.50196);
  vec3 n = d / sqrt(s.xyz * s.xyz + edge * vec3(1.0, 0.0625, 0.0625));
  vec2 q = moved(gl_FragCoord.xy * 2.0);
  float inside = step(2.0, min(min(q.x, q.y), min(u_size.x - q.x, u_size.y - q.y)));
  o = vec4((1.0 - smoothstep(u_range.x, u_range.y, max(n.x, max(n.y, n.z)))) * inside, 0.0, 0.0, 1.0);
}`,de=`
uniform sampler2D u_trust;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_trust, 0) - 1;
  float m = 1.0;
  for (int i = 0; i < 9; i++) m = min(m, texelFetch(u_trust, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).r);
  o = vec4(m, 0.0, 0.0, 1.0);
}`,bt=`
float cubic(sampler2D t, vec2 p, vec2 size) {
  vec2 c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (1.5 * f - 2.5), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (0.5 * f - 0.5);
  vec2 w = w1 + w2, a = (c - 1.0) / size, b = (c + w2 / w) / size, d = (c + 2.0) / size;
  vec4 e = vec4(w.x * w0.y, w0.x * w.y, w3.x * w.y, w.x * w3.y);
  float m = w.x * w.y;
  return (textureLod(t, b, 0.0).r * m + textureLod(t, vec2(b.x, a.y), 0.0).r * e.x + textureLod(t, vec2(a.x, b.y), 0.0).r * e.y
        + textureLod(t, vec2(d.x, b.y), 0.0).r * e.z + textureLod(t, vec2(b.x, d.y), 0.0).r * e.w) / (m + e.x + e.y + e.z + e.w);
}`,_e=D+bt+`
uniform sampler2D u_cur, u_trust, u_drift; uniform float u_weight;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float w = u_weight * textureLod(u_trust, p / u_size, 0.0).r;
  o = vec4(w < 0.002 ? 0.0 : w * (cubic(u_cur, moved(p), u_size) + textureLod(u_drift, p / u_size, 0.0).r), 0.0, 0.0, 0.0);
}`,xe=D+`
uniform sampler2D u_curC, u_trust; uniform float u_weight;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  float w = u_weight * textureLod(u_trust, p / u_size, 0.0).r;
  o = w < 0.002 ? vec4(0.0) : vec4(w * textureLod(u_curC, moved(p) / u_size, 0.0).rg, w, 0.0);
}`,ve=`
uniform sampler2D u_t; uniform float u_count;
out vec4 o;
void main() { vec4 c = texelFetch(u_t, ivec2(gl_FragCoord.xy), 0); o = vec4(c.rg, u_count, 0.0); }`,ge=D+bt+`
uniform sampler2D u_ref, u_cur, u_trust;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  o = vec4(textureLod(u_trust, p / u_size, 0.0).r * (cubic(u_cur, moved(p), u_size) - texelFetch(u_ref, ivec2(p), 0).r), 0.0, 0.0, 1.0);
}`,ye=D+`
uniform sampler2D u_refC, u_curC, u_trust;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  o = vec4(textureLod(u_trust, p / u_size, 0.0).r * (textureLod(u_curC, moved(p) / u_size, 0.0).rg - texelFetch(u_refC, ivec2(gl_FragCoord.xy), 0).rg), 0.0, 1.0);
}`,Mt=[{level:5,stride:4,radius:5,half:4,step:1},{level:3,stride:8,radius:3,half:4,step:2},{level:1,stride:16}];function nt(e){let o={splitY:e.compile("splitY",ie),splitC:e.compile("splitC",ne),down:e.compile("down",rt),detail:e.compile("detail",ae),median:e.compile("median",le),drift:e.compile("drift",fe),diff:e.compile("diff",he),stats:e.compile("stats",pe),trust:e.compile("trust",me),erode:e.compile("erode",de),addY:e.compile("addY",_e),addC:e.compile("addC",xe),first:e.compile("first",ve),residueY:e.compile("residueY",ge),residueC:e.compile("residueC",ye)};for(let t of Mt)o["align"+t.level]=e.compile("align"+t.level,t.radius?ce(t):ue);return o}var we=110;function Ee(e){let o=Array.from({length:8},()=>[[],[],[]]),t=new Array(8).fill(0);for(let c=0;c<e.length;c+=4){let n=e[c+3];if(n<3||n>250)continue;let u=n*8>>8;for(let l=0;l<3;l++)o[u][l].push(e[c+l]);e[c+1]>we&&t[u]++}let r=[.0012,8e-4,.002],s=[.029,.0127,.029],i=o.map((c,n)=>c.map((u,l)=>{if(u.length<24)return NaN;let f=t[n]/u.length;if(f>.6)return 1/0;u.sort((x,d)=>x-d);let m=u[Math.floor(u.length*.3*(1-1.5*f))]/255;return Math.min(s[l],Math.max(r[l],m*m/8*1.2533*1.08))})),a=i.filter(c=>c[0]===1/0).length;for(let c=0;c<3;c++){let n=i.map(u=>u[c]).filter(Number.isFinite);for(let u of i)u[c]===1/0&&(u[c]=n.length?Math.min(...n):.006)}for(let c of V(i,.01))c[2]=Math.max(c[2],c[0]/2);return Object.assign(i,{lost:a})}var I=class{constructor(o,{w:t,h:r,rect:s,gamma:i=1,range:a=[2.2,4.2],stay:c=2e-5,calm:n=.002}){this.g=o,this.p=nt(o),this.w=t,this.h=r,this.gamma=i,this.range=a,this.stay=c,this.calm=n,this.x=Math.max(0,Math.round(s.x)),this.y=Math.max(0,Math.round(s.y)),this.W=Math.floor(Math.min(s.w,t-this.x)/2)*2,this.H=Math.floor(Math.min(s.h,r-this.y)/2)*2,this.steps=Mt.filter(u=>Math.min(this.W,this.H)>>u.level>=8),this.used=0,this.sigma=null,this.bands=null,this.flow=null}split(o){let{g:t,p:r,W:s,H:i}=this,a={u_src:t.upload(o,this.w,this.h),u_origin:[this.x,this.y],u_srcSize:[this.w,this.h],u_gamma:this.gamma},c={y:t.texture(s,i,"r8"),c:t.texture(s/2,i/2,"rg8"),l:[]};t.pass(r.splitY,c.y,a),t.pass(r.splitC,c.c,a);let n=c.y;for(let u=1;u<=this.steps[0].level;u++){let l=t.texture(n.w+1>>1,n.h+1>>1,u===1?"r8":"r16f");t.pass(r.down,l,{u_t:n}),c.l[u]=n=l}return c.bytes=c.y.bytes+c.c.bytes+c.l.reduce((u,l)=>u+l.bytes,0),c}drop(o){this.g.free(o.y,o.c,...o.l)}async sharpest(o){let{g:t,p:r}=this,s=o.map(n=>{let u=t.texture(16,16,"rgba8",!0);return t.pass(r.detail,u,{u_half:n.l[1]||n.y}),u}),i=[];for(let n of s)i.push(await t.read(n));t.free(...s);let a=i.map(n=>n.reduce((u,l,f)=>f%4?u:u+l*l,0)),c=0;for(let n=1;n<a.length;n++)a[n]>a[c]*1.03&&(c=n);return this.best=c,c}begin(o){let{g:t,p:r,W:s,H:i}=this;this.ref=o,this.sumY=t.texture(s,i,"r16f"),this.sumC=t.texture(s/2,i/2,"rgba16f"),t.pass(r.first,this.sumY,{u_t:o.y,u_count:0}),t.pass(r.first,this.sumC,{u_t:o.c,u_count:1}),this.used=1}_align(o){let{g:t,p:r,W:s,H:i}=this,a=this.flow,c=this.flowUv;for(let n of this.steps){let u=this.ref.l[n.level],l=1<<n.level,f=n.stride*l,m=Math.ceil(s/f),x=Math.ceil(i/f),d=t.texture(m,x,"rgba16f"),p=t.texture(m,x,"rgba16f");t.pass(r["align"+n.level],d,{u_ref:u,u_cur:o.l[n.level],u_prev:a||u,u_scale:l,u_stride:f,u_prevUv:c||[0,0],u_known:a?1:0,u_stay:this.stay,u_calm:this.calm}),t.pass(r.median,p,{u_flow:d}),t.free(d,a),a=p,c=[1/(f*m),1/(f*x)]}this.flow=a,this.flowUv=c}async add(o,t=1){try{await this._add(o,t),this.used++}finally{this.drop(o)}}async _add(o,t){let{g:r,p:s,W:i,H:a,ref:c}=this;this._align(o);let n={u_flow:this.flow,u_flowUv:this.flowUv,u_size:[i,a]},u=r.texture(4,4,"r16f"),l=Math.min(3,o.l.length-1);r.pass(s.drift,u,{...n,u_ref:c.l[l],u_cur:o.l[l]});let f=r.texture(i/2,a/2,"rgba8"),m=r.texture(Math.ceil(i/4),Math.ceil(a/4),"rgba8"),x=r.texture(Math.ceil(i/8),Math.ceil(a/8),"rgba8");if(r.pass(s.diff,f,{...n,u_ref:c.y,u_cur:o.y,u_refC:c.c,u_curC:o.c,u_drift:u}),r.pass(s.down,m,{u_t:f}),r.pass(s.down,x,{u_t:m}),!this.sigma||this.sigma.lost){let v=r.texture(i/16,a/16,"rgba8",!0);r.pass(s.stats,v,{u_diff:f,u_wide:x});let g=Ee(await r.read(v));r.free(v),(!this.sigma||g.lost<this.sigma.lost)&&(this.sigma=g)}let d=r.texture(i/2,a/2,"r8"),p=r.texture(i/2,a/2,"r8");if(r.pass(s.trust,d,{...n,u_diff:f,u_wide:x,u_sigma:this.sigma.flatMap(v=>[...v,0]),u_range:this.range}),r.pass(s.erode,p,{u_trust:d}),r.free(f,m,x,d),!this.bands){let v=r.texture(i,a,"r16f"),g=r.texture(i/2,a/2,"rg16f");r.pass(s.residueY,v,{...n,u_ref:c.y,u_cur:o.y,u_trust:p}),r.pass(s.residueC,g,{...n,u_refC:c.c,u_curC:o.c,u_trust:p}),this.bands=await gt(r,v,g,c.l[c.l.length-1],p)}r.pass(s.addY,this.sumY,{...n,u_cur:o.y,u_trust:p,u_drift:u,u_weight:t},!0),r.pass(s.addC,this.sumC,{...n,u_curC:o.c,u_trust:p,u_weight:t},!0),r.free(u,p)}get grain(){return this.bands?this.bands.grain*255:0}release(){this.ref&&this.drop(this.ref),this.g.free(this.flow,this.sumY,this.sumC),this.ref=this.flow=null}result(){return this.drop(this.ref),this.g.free(this.flow),this.ref=this.flow=null,{y:this.sumY,c:this.sumC,W:this.W,H:this.H,frames:this.used,bands:this.bands}}};var St=e=>String(e).padStart(2,"0"),C=e=>[4,1,[e>>>24,e>>>16&255,e>>>8&255,e&255]],P=e=>[3,1,[e>>>8&255,e&255]],Lt=(e,o)=>[5,1,[...C(e)[2],...C(o)[2]]],at=e=>[7,e.length,e],B=e=>Array.from(e,o=>o.charCodeAt(0)),K=e=>[2,e.length+1,[...B(e),0]];function Ft(e,o){let t=[o.length>>8,o.length&255],r=[],s=e+2+o.length*12+4;for(let[i,[a,c,n]]of o)t.push(i>>8,i&255,0,a,...C(c)[2]),n.length>4?(t.push(...C(s+r.length)[2]),r.push(...n),r.length&1&&r.push(0)):t.push(...n,...[0,0,0,0].slice(n.length));return[...t,0,0,0,0,...r]}function be({created:e,offsetMinutes:o,w:t,h:r,software:s="",orientation:i=1,colorSpace:a=1,scene:c=0}){if(!(e>=0&&e<2533707648e5))throw new RangeError("exif: bad capture time");let n=Math.round(o??-new Date(e).getTimezoneOffset());if(!(Math.abs(n)<1440))throw new RangeError("exif: bad time zone");if(!(t>0&&r>0&&t<=65535&&r<=65535))throw new RangeError("exif: bad size");let u=new Date(e+n*6e4).toISOString(),l=K(u.slice(0,10).replace(/-/g,":")+" "+u.slice(11,19)),f=K(u.slice(20,23)),m=K((n<0?"-":"+")+St(Math.trunc(Math.abs(n)/60))+":"+St(Math.abs(n)%60)),x=String(s).replace(/[^\x20-\x7e]/g,"?").slice(0,63),d=_=>Ft(8,[[274,P(i)],[282,Lt(72,1)],[283,Lt(72,1)],[296,P(2)],...x?[[305,K(x)]]:[],[306,l],[531,P(1)],[34665,C(_)]]),p=8+d(0).length,v=[77,77,0,42,0,0,0,8,...d(p),...Ft(p,[[36864,at(B("0232"))],[36867,l],[36868,l],[36880,m],[36881,m],[36882,m],[37121,at([1,2,3,0])],[37520,f],[37521,f],[37522,f],[40960,at(B("0100"))],[40961,P(a)],[40962,C(t)],[40963,C(r)],[41990,P(c)]])],g=8+v.length;return Uint8Array.from([255,225,g>>8,g&255,...B("Exif"),0,0,...v])}var Me=new Set([271,272,33434,34853,36867,36868,37500]);function Se(e){let o={capture:!1,orientation:1,colorSpace:0};try{let t=e.getUint16(0)===18761,r=(s,i)=>{let a=e.getUint16(s,t);for(let c=0;c<a;c++){let n=s+2+c*12,u=e.getUint16(n,t);Me.has(u)?o.capture=!0:u===274?o.orientation=e.getUint16(n+8,t):u===40961?o.colorSpace=e.getUint16(n+8,t):u===34665&&i&&r(e.getUint32(n+8,t),!1)}};r(e.getUint32(4,t),!0)}catch{}return o.orientation>=1&&o.orientation<=8||(o.orientation=1),o}var N=e=>new TypeError("exif: "+e);function Le(e){if(e.length<4||e[0]!==255||e[1]!==216||e[2]!==255)throw N("not a JPEG");let o=new DataView(e.buffer,e.byteOffset,e.byteLength),t={at:2,end:2,w:0,h:0,old:null,wide:!1},r=(s,i)=>B(i).every((a,c)=>e[s+4+c]===a);for(let s=2,i=!0;;){if(s+4>e.length)return{need:s+4};if(e[s]!==255)throw N("damaged JPEG");let a=e[s+1];if(a===255){s++;continue}if(a===218)break;let c=s+2+o.getUint16(s+2);if(a<192||a>=208&&a<=217||c<s+4)throw N("damaged JPEG");if(c>e.length)return{need:c+4};if(a===224&&i&&(r(s,"JFIF\0")||r(s,"JFXX\0")))t.at=t.end=c;else{if(i=!1,a===225&&!t.old&&r(s,"Exif\0\0")&&(t.old=Se(new DataView(e.buffer,e.byteOffset+s+10,Math.max(0,c-s-10))),t.at=s,t.end=c),a===226&&r(s,"ICC_PROFILE\0")&&e[s+16]===1){let n=String.fromCharCode(...e.subarray(s,Math.min(c,s+4096))).replace(/\0/g,"");t.wide=(/sRGB|P3/.exec(n)||[])[0]!=="sRGB"}a>=192&&a<=207&&a!==196&&a!==200&&a!==204&&(t.h=o.getUint16(s+5),t.w=o.getUint16(s+7))}s=c}if(!t.w||!t.h)throw N("damaged JPEG");return t}async function Tt(e,o){for(;;){let t=new Uint8Array(await(o<e.size?e.slice(0,o):e).arrayBuffer()),r=Le(t);if(!r.need)return{b:t,r};if(r.need>e.size)throw N("truncated JPEG");o=Math.min(e.size,r.need+4096)}}async function Ct(e){try{let o=new DataView(await e.slice(0,24).arrayBuffer());if(o.getUint32(0)===2303741511&&o.getUint32(12)===1229472850)return{w:o.getUint32(16),h:o.getUint32(20)};let{r:t}=await Tt(e,Math.min(e.size,4096));return{w:t.w,h:t.h}}catch{return null}}async function zt(e,o,{parts:t=!1}={}){let{b:r,r:s}=await Tt(e,t?Math.min(e.size,4096):e.size);if(s.old&&s.old.capture)return e;let i=be({...o,w:s.w,h:s.h,orientation:s.old?s.old.orientation:1,colorSpace:s.old&&s.old.colorSpace||(s.wide?65535:1)}),a=t?[e.slice(0,s.at),i,e.slice(s.end)]:[r.subarray(0,s.at),i,r.subarray(s.end)];return new Blob(a,{type:"image/jpeg"})}var Fe=360;async function ct(e,o,t,r,s){let i=await e.convertToBlob({type:"image/jpeg",quality:r}),a=i&&await Ct(i);if(!(a?a.w===o&&a.h===t:i&&i.type==="image/jpeg")||i.size<100+o*t/2e3)throw new Error("Could not encode image");if(!s)return i;try{return await zt(i,s)}catch{return i}}function ut(e,o,t){let r=Math.min(1,Fe/Math.max(o,t)),s=new OffscreenCanvas(Math.max(1,Math.round(o*r)),Math.max(1,Math.round(t*r))),i=s.getContext("2d",{alpha:!1});return i.imageSmoothingQuality="high",i.drawImage(e,0,0,s.width,s.height),s}var Te=3,Ce=12e7,ze=1e3,h=null,L=!1,S=new Map,kt=Promise.resolve(),At=Promise.resolve(),Rt="",Ut=[],$=!1,Dt=0,O=e=>String(e&&e.message||e).slice(0,300);function J(e){L||(L=!0,postMessage({t:"lost",why:O(e)}))}var ke={async start(){try{let e=new OffscreenCanvas(1,1);e.addEventListener("webglcontextlost",()=>J("graphics context lost")),h=new G(e),nt(h),R(h),h.compile("size",Bt),await h.ready();let o=performance.now();await Be(),postMessage({t:"ready",ok:!0,ms:Math.round(performance.now()-o),max:h.maxSize})}catch(e){L=!0,postMessage({t:"ready",ok:!1,why:O(e),lost:!!e.fatal||!!h&&h.lost})}},open(e){$=!1;let o={...e,rect:Ae(e.rect,e.w,e.h),parts:[],got:0,wake(){}};S.set(e.id,o),e.look==="plain"?Nt(o):kt=kt.then(()=>Nt(o))},frame({id:e,frame:o}){let t=S.get(e);try{if(!t||t.closed||L)return;t.look==="plain"?t.picture=De(t,o):(t.burst||(t.burst=new I(h,t)),t.parts.push(t.burst.split(o)),t.size||(t.size=lt(t)))}catch(r){h.lost||r.fatal?J(r):t.bad=r}finally{o.close(),Ut.push({t:"took",id:e,n:t?++t.got:0}),ft(),t&&t.wake()}},proof({id:e,coming:o,picture:t=null}){let r=S.get(e);r&&!r.dropped?(r.waiting=!!o,r.proof=t,r.wake()):t&&t.close()},close({id:e}){let o=S.get(e);o&&(o.closed=!0,o.wake())},drop({id:e}){let o=S.get(e);o&&(o.dropped=o.closed=!0,o.wake())},encode(e){At=At.then(async()=>{try{let{width:o,height:t}=e.picture,r=new OffscreenCanvas(o,t);r.getContext("2d",{alpha:!1}).drawImage(e.picture,0,0),e.picture.close();let[s,i]=await Promise.all([ct(r,o,t,e.quality,e.meta),Pt(ut(r,o,t))]);r.width=r.height=1,postMessage({t:"done",id:e.id,blob:s,thumb:i,w:o,h:t,info:{}})}catch(o){postMessage({t:"failed",id:e.id,why:O(o)})}})},async colour({frame:e,w:o,h:t,seen:r,known:s}){let i={t:"colour"};$=!1;try{if(L)return;let a=h.upload(e,o,t),c=lt({w:o,h:t}),n=h.texture(r.w,r.h,"rgba8",!0);h.pass(R(h).mean,n,{u_t:a,u_size:[n.w,n.h]});let u=await h.read(n);h.free(n),Object.assign(i,Pe(u,r.px,s)),await Promise.all([c,h.settled()]),i.size=o+"x"+t}catch(a){if(h.lost||a.fatal)return J(a);i.why=O(a)}finally{e.close(),Q()}postMessage(i)},rest(){$=!0,Q()}};onmessage=({data:e})=>ke[e.t](e);function ft(){let e=0;for(let o of S.values())for(let t of o.parts)e+=t.bytes;if(e<Ce)for(let o of Ut.splice(0))postMessage(o)}function Q(e=$){clearTimeout(Dt),!(S.size||L||!h)&&(e?h.reset():Dt=setTimeout(()=>Q(!0),ze))}function Ae(e,o,t){let r=(c,n)=>Math.max(2,Math.min(Math.floor(c/2),n>>1)*2),s=r(e.w,o),i=r(e.h,t),a=(c,n)=>Math.max(0,Math.min(Math.round(c/2)*2,n&-2));return{x:a(e.x,o-s),y:a(e.y,t-i),w:s,h:i}}function lt({w:e,h:o}){if(Rt===e+"x"+o)return Promise.resolve();let t=h.texture(1,1,"rgba8",!0);h.pass(h.compile("size",Bt),t,{u_src:h.input});let r=h.read(t).then(s=>{if(h.free(t),s[0]*256+s[1]!==e||s[2]*256+s[3]!==o)throw new Error("camera frames arrive turned");Rt=e+"x"+o});return r.catch(()=>{}),r}var ht=new Error("nobody wants this photo any more");async function Z(e,o){for(;;){if(e.dropped)throw ht;if(L||o())return;await new Promise(t=>{e.wake=t})}}async function Nt(e){try{if(e.look==="plain"){if(await Z(e,()=>e.picture||e.closed),!e.picture)throw e.bad||new Error("no frame arrived")}else await Re(e);await Ne(e,await e.picture)}catch(o){h.lost||o.fatal?J(o):o!==ht&&postMessage({t:"failed",id:e.id,why:O(o)})}finally{S.delete(e.id),e.proof&&e.proof.close(),e.burst&&!L&&(e.parts.forEach(o=>e.burst.drop(o)),e.burst.release()),ft(),Q()}}async function Re(e){let o=performance.now(),t=Math.min(Te,e.most);if(await Z(e,()=>e.parts.length>=t||e.closed),!e.parts.length)throw e.bad||new Error("no frame arrived");await e.size;let r=e.burst,s=u=>e.parts.splice(u,1)[0];r.begin(s(e.parts.length>1?await r.sharpest(e.parts.slice(0,t)):0));let i=!1;for(;ft(),await Z(e,()=>e.parts.length||e.closed),!!e.parts.length;)if(await r.add(s(0)),await h.done(),postMessage({t:"step",id:e.id}),!i&&(r.bands||r.used>2)){i=!0;let u=Math.max(e.least,Math.min(e.most,Math.ceil((r.grain/1.6)**2)));postMessage({t:"want",id:e.id,n:u})}let a=r.result(),c=performance.now();h.trim(),h.dropInput();let{gain:n}=await it(h,a,{look:U[e.look]||U.photo,matrix:e.matrix,mirror:e.mirror,check:()=>{if(e.dropped)throw ht},show:()=>{e.picture=It(e)}});e.info={frames:r.used,best:r.best||0,grain:+r.grain.toFixed(1),gain:+n.toFixed(2),merge:Math.round(c-o),finish:Math.round(performance.now()-c)},postMessage({t:"step",id:e.id})}function De(e,o){Et(h,o,e);let t=lt(e);return o.close(),Promise.all([It(e),t]).then(([r])=>r)}async function It(e){let o=performance.now(),{w:t,h:r}=e.rect;h.trim(),h.dropInput();let s=ut(h.canvas,t,r),i=e.out==="picture"?h.canvas.transferToImageBitmap():null;try{let[a,c]=await Promise.all([i?void 0:ct(h.canvas,t,r,e.quality,e.meta),i?void 0:Pt(s),h.settled()]);return{w:t,h:r,blob:a,thumb:c,picture:i,preview:s,encode:Math.round(performance.now()-o)}}catch(a){throw i&&i.close(),a}}async function Ne(e,{preview:o,encode:t,...r}){let s={...e.info,encode:t,peak:Math.round(h.peak/1e6)};if(h.peak=h.bytes,e.waiting&&await Promise.race([Z(e,()=>!e.waiting),new Promise(i=>setTimeout(i,1500))]),e.proof&&(s.match=+Ue(o,e.proof,e.matrix).toFixed(3),s.match<.75))throw r.picture&&r.picture.close(),new Error("the picture does not match the shutter frame ("+s.match+")");postMessage({t:"done",id:e.id,...r,info:s},r.picture?[r.picture]:[])}var Pt=e=>e.convertToBlob({type:"image/jpeg",quality:.75});function Ue(e,o,t){let[s,i]=[e,o].map(c=>{let n=new OffscreenCanvas(24,24).getContext("2d",{alpha:!1,willReadFrequently:!0});n.imageSmoothingQuality="high",n.drawImage(c,0,0,24,24);let u=n.getImageData(0,0,24,24).data;c===o&&t&&Ie(u,t);let l=Array.from({length:576},(m,x)=>.299*u[x*4]+.587*u[x*4+1]+.114*u[x*4+2]),f=l.reduce((m,x)=>m+x,0)/l.length;return l.map(m=>m-f)}),a=(c,n)=>c.reduce((u,l,f)=>u+l*n[f],0);return a(i,i)/i.length<4?1:a(s,i)/Math.sqrt(a(s,s)*a(i,i)+1e-9)}function Ie(e,o){for(let t=0;t<e.length;t+=4){let[r,s,i]=[e[t],e[t+1],e[t+2]];for(let a=0;a<3;a++)e[t+a]=o[a*4]*r+o[a*4+1]*s+o[a*4+2]*i+o[a*4+3]}}function Pe(e,o,t=1){let r=[];for(let n=0;n<e.length;n++)n%4!==3&&e[n]>6&&e[n]<249&&o[n]<253&&r.push([e[n]/255,o[n]/255]);if(r.length<200)return{};let s=[t,1,1.96,2.22].map(n=>({gamma:n,off:r.reduce((u,[l,f])=>u+Math.abs(_t(l,n)-f),0)/r.length})),i=Math.min(...s.map(n=>n.off)),{gamma:a,off:c}=s.find(n=>n.off<=i+.0015);return{gamma:i<.04?a:void 0,off:+c.toFixed(4)}}var Bt=`
uniform sampler2D u_src;
out vec4 o;
void main() { ivec2 s = textureSize(u_src, 0); o = vec4(s.x / 256, s.x % 256, s.y / 256, s.y % 256) / 255.0; }`;async function Be(){let t=(u,l,f)=>{let m=new Uint8ClampedArray(368640),x=f;for(let d=0;d<320;d++)for(let p=0;p<288;p++){let v=p+u,g=d+l,_=(d*288+p)*4;x=x*1103515245+12345&2147483647;let w=(x>>12)%33-16,E=24*Math.sin(v/5)*Math.cos(g/7)+20*Math.sin((v+g)/23);m[_]=(v>144?190:70)+E+w,m[_+1]=120+E+w,m[_+2]=(g>160?180:60)+E+w,m[_+3]=255}return new ImageData(m,288,320)},r=new I(h,{w:288,h:320,rect:{x:0,y:0,w:288,h:320}});r.begin(r.split(t(0,0,1))),await r.add(r.split(t(3,-2,2))),await r.add(r.split(t(-4,1,3)));let s;await it(h,r.result(),{look:U.photo,show:u=>{let f=new OffscreenCanvas(288,320).getContext("2d",{alpha:!1,willReadFrequently:!0});f.drawImage(u,0,0),s=f.getImageData(0,0,288,320).data}}),r.release(),h.reset();let i=(u,l)=>{let f=[0,0,0];for(let m=l;m<l+60;m++)for(let x=u;x<u+60;x++)for(let d=0;d<3;d++)f[d]+=s[(m*288+x)*4+d]/3600;return f},a=i(20,20),c=i(208,20),n=i(20,240);if(!(c[0]-a[0]>60&&n[2]-a[2]>60&&Math.abs(c[2]-a[2])<25&&Math.abs(n[0]-a[0])<25))throw new Error("self test: "+[a,c,n].map(u=>u.map(Math.round).join(",")).join(" "))}})();

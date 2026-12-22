(()=>{var Xe=`#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`,Ye=`#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
`,le={r8:["R8","RED","UNSIGNED_BYTE",1],rg8:["RG8","RG","UNSIGNED_BYTE",2],rgba8:["RGBA8","RGBA","UNSIGNED_BYTE",4],r16f:["R16F","RED","HALF_FLOAT",2],rg16f:["RG16F","RG","HALF_FLOAT",4],rgba16f:["RGBA16F","RGBA","HALF_FLOAT",8]},N=t=>Object.assign(new Error(t),{fatal:!0}),G=class{constructor(o){let e=o.getContext("webgl2",{alpha:!1,antialias:!1,depth:!1,stencil:!1,powerPreference:"high-performance"});if(!e)throw new Error("no WebGL2");if(!e.getExtension("EXT_color_buffer_float")&&!e.getExtension("EXT_color_buffer_half_float"))throw new Error("no half-float targets");this.gl=e,this.canvas=o,this.maxSize=e.getParameter(e.MAX_TEXTURE_SIZE),this.parallel=e.getExtension("KHR_parallel_shader_compile"),this.fbo=e.createFramebuffer(),e.bindVertexArray(e.createVertexArray()),e.disable(e.DITHER),e.blendFunc(e.ONE,e.ONE),e.pixelStorei(e.UNPACK_ALIGNMENT,1),e.pixelStorei(e.PACK_ALIGNMENT,1),this.programs=new Map,this.live=new Set,this.pool=new Map,this.bytes=0,this.peak=0,this.count=0}get lost(){return this.gl.isContextLost()}compile(o,e){let r=this.programs.get(o);if(r)return r;let s=this.gl,i=s.createProgram(),a=[[s.VERTEX_SHADER,Xe],[s.FRAGMENT_SHADER,Ye+e]].map(([n,u])=>{let l=s.createShader(n);return s.shaderSource(l,u),s.compileShader(l),s.attachShader(i,l),l});s.linkProgram(i);let c={key:o,program:i,shaders:a,uniforms:null};return this.programs.set(o,c),c}async ready(){let o=this.gl;for(let e of this.programs.values()){for(;this.parallel&&!e.uniforms&&!o.isContextLost()&&!o.getProgramParameter(e.program,this.parallel.COMPLETION_STATUS_KHR);)await fe(4);this._link(e)}}_link(o){if(o.uniforms)return;let e=this.gl,{program:r}=o;if(!e.getProgramParameter(r,e.LINK_STATUS))throw e.isContextLost()?N("graphics context lost"):new Error("shader "+o.key+": "+o.shaders.map(i=>e.getShaderInfoLog(i)).join(" ").trim()+e.getProgramInfoLog(r));o.shaders.forEach(i=>e.deleteShader(i)),o.uniforms={};let s=e.getProgramParameter(r,e.ACTIVE_UNIFORMS);for(let i=0;i<s;i++){let{name:a,type:c,size:n}=e.getActiveUniform(r,i);o.uniforms[a.replace("[0]","")]={at:e.getUniformLocation(r,a),type:c,list:n>1}}}texture(o,e,r,s=!1){let i=this.gl;o=Math.max(1,Math.round(o)),e=Math.max(1,Math.round(e));let a=o+"x"+e+r+s,c=this.pool.get(a),n=c&&c.pop();if(!n){let[u,,,l]=le[r],f=i.createTexture();i.activeTexture(i.TEXTURE0),i.bindTexture(i.TEXTURE_2D,f),i.texStorage2D(i.TEXTURE_2D,1,i[u],o,e),this._sampling(s?i.NEAREST:i.LINEAR),this._attach(f),i.clearColor(0,0,0,0),i.clear(i.COLOR_BUFFER_BIT),n={t:f,w:o,h:e,format:r,key:a,bytes:o*e*l},this.bytes+=n.bytes,this.peak=Math.max(this.peak,this.bytes)}return this.live.add(n),n}_sampling(o){let e=this.gl;e.texParameteri(e.TEXTURE_2D,e.TEXTURE_MIN_FILTER,o),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_MAG_FILTER,o),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_WRAP_S,e.CLAMP_TO_EDGE),e.texParameteri(e.TEXTURE_2D,e.TEXTURE_WRAP_T,e.CLAMP_TO_EDGE)}_attach(o){let e=this.gl;e.bindFramebuffer(e.FRAMEBUFFER,this.fbo),e.framebufferTexture2D(e.FRAMEBUFFER,e.COLOR_ATTACHMENT0,e.TEXTURE_2D,o,0)}free(...o){for(let e of o)!e||!this.live.delete(e)||(this.pool.has(e.key)||this.pool.set(e.key,[]),this.pool.get(e.key).push(e))}trim(){for(let o of this.pool.values())for(let e of o)this.gl.deleteTexture(e.t),this.bytes-=e.bytes;this.pool.clear()}upload(o,e,r){let s=this.gl;this.input||(this.input={t:s.createTexture(),w:0,h:0,bytes:0});let i=this.input;return s.activeTexture(s.TEXTURE0),s.bindTexture(s.TEXTURE_2D,i.t),this._attach(i.t),this._attach(null),s.texImage2D(s.TEXTURE_2D,0,s.RGBA8,s.RGBA,s.UNSIGNED_BYTE,o),this._sampling(s.LINEAR),this.bytes+=e*r*4-i.bytes,this.peak=Math.max(this.peak,this.bytes),Object.assign(i,{w:e,h:r,bytes:e*r*4}),i}resize(o,e){let{canvas:r}=this;r.width===o&&r.height===e||(this.bytes+=(o*e-r.width*r.height)*4,this.peak=Math.max(this.peak,this.bytes),r.width=o,r.height=e)}dropInput(){this.input&&(this.gl.deleteTexture(this.input.t),this.bytes-=this.input.bytes,this.input=null)}data(o,e){let r=this.gl,[,s,i]=le[o.format];r.activeTexture(r.TEXTURE0),r.bindTexture(r.TEXTURE_2D,o.t),r.texSubImage2D(r.TEXTURE_2D,0,0,0,o.w,o.h,r[s],r[i],e)}pass(o,e,r,s=!1){let i=this.gl;this._link(o),i.useProgram(o.program),e?this._attach(e.t):i.bindFramebuffer(i.FRAMEBUFFER,null),i.viewport(0,0,e?e.w:this.canvas.width,e?e.h:this.canvas.height);let a=0;for(let c in r){let n=o.uniforms[c],u=r[c];if(n)if(n.type===i.SAMPLER_2D)i.activeTexture(i.TEXTURE0+a),i.bindTexture(i.TEXTURE_2D,u.t),i.uniform1i(n.at,a++);else if(n.type===i.FLOAT)n.list?i.uniform1fv(n.at,u):i.uniform1f(n.at,u);else if(n.type===i.FLOAT_VEC2)i.uniform2fv(n.at,u);else if(n.type===i.FLOAT_VEC3)i.uniform3fv(n.at,u);else if(n.type===i.FLOAT_VEC4)i.uniform4fv(n.at,u);else if(n.type===i.INT)i.uniform1i(n.at,u);else throw new Error("uniform "+c)}s&&i.enable(i.BLEND),i.drawArrays(i.TRIANGLES,0,3),s&&i.disable(i.BLEND)}async done(o=8e3){let e=this.gl,r=e.fenceSync(e.SYNC_GPU_COMMANDS_COMPLETE,0);e.flush();let s=performance.now();try{for(;;){if(!r||e.isContextLost())throw N("graphics context lost");let i=e.clientWaitSync(r,0,0);if(i===e.ALREADY_SIGNALED||i===e.CONDITION_SATISFIED)return;if(i===e.WAIT_FAILED)throw N("graphics context lost");if(performance.now()-s>o)throw N("the graphics processor does not answer");await fe(2)}}finally{r&&e.deleteSync(r)}}async read(o){let e=this.gl,r=new Uint8Array(o.w*o.h*4),s=e.createBuffer();e.bindBuffer(e.PIXEL_PACK_BUFFER,s),e.bufferData(e.PIXEL_PACK_BUFFER,r.length,e.STREAM_READ),this._attach(o.t),e.readPixels(0,0,o.w,o.h,e.RGBA,e.UNSIGNED_BYTE,0),e.bindBuffer(e.PIXEL_PACK_BUFFER,null);try{return await this.done(),e.bindBuffer(e.PIXEL_PACK_BUFFER,s),e.getBufferSubData(e.PIXEL_PACK_BUFFER,0,r),e.bindBuffer(e.PIXEL_PACK_BUFFER,null),r}finally{e.deleteBuffer(s)}}async settled(){let o=this.gl,e=o.getError();if(e)throw N(e===o.OUT_OF_MEMORY?"out of graphics memory":"graphics error "+e);let r=this.count=this.count%255+1,s=this.texture(1,1,"rgba8",!0);this._attach(s.t),o.clearColor(r/255,0,0,1),o.clear(o.COLOR_BUFFER_BIT);let i=await this.read(s);if(this.free(s),i[0]!==r)throw new Error("the picture was not drawn")}reset(){this.free(...this.live),this.trim(),this.dropInput(),this.resize(1,1)}},fe=t=>new Promise(o=>setTimeout(o,t));var W=`
uniform float u_gamma;
vec3 seen(vec3 c) {
  if (u_gamma < 1.5) return c;
  vec3 l = u_gamma < 2.1 ? pow(max(c, 1e-4), vec3(1.961)) : mix(c / 4.5, pow((c + 0.099) / 1.099, vec3(1.0 / 0.45)), step(0.081, c));
  return mix(l * 12.92, 1.055 * pow(max(l, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, l));
}`;function pe(t,o){if(o<1.5)return t;let e=o<2.1?t**1.961:t<.081?t/4.5:((t+.099)/1.099)**(1/.45);return e<.0031308?e*12.92:1.055*e**(1/2.4)-.055}var te=`
uniform sampler2D u_t;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_t, 0)), p = gl_FragCoord.xy * 2.0;
  o = 0.25 * (textureLod(u_t, (p + vec2(-0.75, -0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, -0.75)) * px, 0.0)
            + textureLod(u_t, (p + vec2(-0.75, 0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, 0.75)) * px, 0.0));
}`,q=`
vec4 up(sampler2D t, vec2 p) { return textureLod(t, p * 0.5 / vec2(textureSize(t, 0)), 0.0); }`,We=q+`
uniform sampler2D u_y, u_c;
out vec4 o;
void main() { o = vec4(texelFetch(u_y, ivec2(gl_FragCoord.xy), 0).r / max(up(u_c, gl_FragCoord.xy).b, 0.01), 0.0, 0.0, 1.0); }`,qe=`
uniform sampler2D u_c;
out vec4 o;
void main() { vec4 c = texelFetch(u_c, ivec2(gl_FragCoord.xy), 0); o = vec4(c.rg / max(c.b, 0.01) - 0.50196, 0.0, 1.0); }`,Ve=q+`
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
}`,oe=q+`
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
}`,me=`
uniform float u_boost, u_limit, u_rest;
float refine(float b, float k) { float r = b / u_limit; return b * (mix(u_rest, 1.0, k) + u_boost * k * k / (1.0 + r * r)); }`,Ke=oe+me+`
uniform sampler2D u_fine, u_coarse, u_done;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float base = up(u_coarse, p).r;
  o = vec4(up(u_done, p).r + refine(texelFetch(u_fine, ivec2(p), 0).r - base, keep(base, p)), 0.0, 0.0, 1.0);
}`,$e=oe+`
uniform sampler2D u_fine, u_coarse, u_done, u_luma;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  o = vec4(up(u_done, p).rg + (texelFetch(u_fine, ivec2(p), 0).rg - up(u_coarse, p).rg) * keep(textureLod(u_luma, p / u_size, 0.0).r, p), 0.0, 1.0);
}`,Je=q+`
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
}`,Qe=`
uniform sampler2D u_t; uniform vec2 u_size;
out vec4 o;
void main() { o = vec4(textureLod(u_t, gl_FragCoord.xy / u_size, 0.0).r, 0.0, 0.0, 1.0); }`,de=`
uniform float u_mirror, u_height, u_width;
uniform vec4 u_m0, u_m1, u_m2; // colour filter by rows, offsets in 0..1
out vec4 o;
vec2 place() { return vec2(u_mirror > 0.5 ? u_width - gl_FragCoord.x : gl_FragCoord.x, u_height - gl_FragCoord.y); }
float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
void put(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  o = vec4(vec3(dot(u_m0.rgb, c) + u_m0.a, dot(u_m1.rgb, c) + u_m1.a, dot(u_m2.rgb, c) + u_m2.a) + (hash(gl_FragCoord.xy) - 0.5) / 255.0, 1.0);
}`,Ze=oe+me+de+`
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
}`,je=W+de+`
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
void main() { put(seen(textureLod(u_src, (place() + u_origin) / u_srcSize, 0.0).rgb)); }`,et=`
uniform sampler2D u_t; uniform vec2 u_size;
out vec4 o;
void main() {
  vec3 s = vec3(0.0);
  for (int i = 0; i < 64; i++) s += textureLod(u_t, (floor(gl_FragCoord.xy) + (vec2(i % 8, i / 8) + 0.5) / 8.0) / u_size, 0.0).rgb;
  o = vec4(s / 64.0, 1.0);
}`;function k(t){let o={resolveY:We,resolveC:qe,down:te,energy:Ve,upY:Ke,upC:$e,band:Je,small:Qe,final:Ze,plain:je,mean:et},e={};for(let r in o)e[r]=t.compile(r,o[r]);return e}var z=t=>t+1>>1;function X(t,o,e,r){let s=[e];for(let i=0;i<r;i++){let a=t.texture(z(s[i].w),z(s[i].h),e.format);t.pass(o.down,a,{u_t:s[i]}),s.push(a)}return s}var ee=class{constructor(o,e,r){this.w=e,this.h=r,this.y=new Float32Array(e*r);for(let s=0;s<this.y.length;s++)this.y[s]=o[s*4]/255}at(o,e){return this.y[Math.min(this.h-1,Math.floor(e*this.h))*this.w+Math.min(this.w-1,Math.floor(o*this.w))]}};async function _e(t,o,e){let r=t.texture(e.w,e.h,"rgba8",!0);t.pass(o.small,r,{u_t:e,u_size:[e.w,e.h]});let s=await t.read(r);return t.free(r),new ee(s,e.w,e.h)}function re(t,o){for(let e=0;e<t[0].length;e++){let r=t.map((s,i)=>[i,s[e]]).filter(s=>Number.isFinite(s[1]));t.forEach((s,i)=>{Number.isFinite(s[e])||(s[e]=r.length?r.reduce((a,c)=>Math.abs(c[0]-i)<Math.abs(a[0]-i)?c:a)[1]:o)})}return t}async function Y(t,o,e,r,s,i){let a=Array.from({length:8},()=>new Array(4).fill(NaN)),c=[];for(let n=0;n<4;n++){let u=n===0?16:8,l=t.texture(e[n].w/u,e[n].h/u,"rgba8",!0);t.pass(o.band,l,{u_fine:e[n],u_coarse:e[n+1],u_block:u}),c.push(l)}for(let n=0;n<4;n++){let{w:u,h:l}=c[n],f=await t.read(c[n]),x=Array.from({length:8},()=>[]);for(let m=0;m<l;m++)for(let p=0;p<u;p++){let d=r.at((p+.5)/u,(m+.5)/l);i<1&&!f[(m*u+p)*4]||d>.01&&d<.985&&x[Math.min(7,Math.floor(d*8))].push(f[(m*u+p)*4])}x.forEach((m,p)=>{if(m.length<12)return;m.sort((g,y)=>g-y);let d=m[Math.floor(m.length*s)]/255;a[p][n]=d*d/8*1.2533*i})}return t.free(...c),re(a,0)}async function xe(t,o,e,r){let s=k(t),i=await _e(t,s,r),a=X(t,s,o,4),c=X(t,s,e,4),n={y:await Y(t,s,a,i,.4,Math.SQRT1_2),c:await Y(t,s,c,i,.4,Math.SQRT1_2)};return t.free(...a,...c),n}var tt={y:[.075,.035,.016,.009],c:[.05,.04,.03,.02]};function ot(t,o,e){let r=Math.sqrt(e),s=i=>o[i].map((a,c)=>a.map((n,u)=>t?Math.min(Math.max(t[i][c][u],n*r),t[i][c][u]*1.5):Math.min(n,tt[i][u])));return{y:s("y"),c:s("c")}}function C(t,o,e,r){let s=2*r+1,i=new Float32Array(o*e),a=new Float32Array(o*e);for(let c=0;c<e;c++){let n=c*o,u=0;for(let l=-r;l<=r;l++)u+=t[n+Math.max(0,Math.min(o-1,l))];for(let l=0;l<o;l++)i[n+l]=u/s,u+=t[n+Math.min(o-1,l+r+1)]-t[n+Math.max(0,l-r)]}for(let c=0;c<o;c++){let n=0;for(let u=-r;u<=r;u++)n+=i[Math.max(0,Math.min(e-1,u))*o+c];for(let u=0;u<e;u++)a[u*o+c]=n/s,n+=i[Math.min(e-1,u+r+1)*o+c]-i[Math.max(0,u-r)*o+c]}return a}function rt({w:t,h:o,y:e},r){let s=t*o,i=Math.min(r.black,Math.max(0,Float32Array.from(e).sort()[Math.floor(.004*s)]-.008)),a=e.map(v=>v*v*(1+i)/(v+i+1e-5)),c=Float32Array.from(a).sort(),n=v=>c[Math.min(s-1,Math.floor(v*s))],u=.5*(a.reduce((v,b)=>v+b,0)/s+n(.5)),l=.92/Math.max(n(.99),.05),f=Math.max(1,Math.min(r.most,1+(Math.min(l,r.target/Math.max(u,.01))-1)*.8)),x=Math.max(0,1-n(.1)*f/.3),m=r.lift*(.35+.65*x),p=new Float32Array(s);for(let v=0;v<s;v++){let b=Math.min(1,a[v]*f);p[v]=Math.log2(f*(1+m*(1-b)**3)*(1-r.hold*.43*Math.max(0,b-.72)))}let d=Math.max(2,Math.round(Math.max(t,o)/24)),g=(v,b)=>v.map((He,Ge)=>He*b[Ge]),y=C(a,t,o,d),_=C(p,t,o,d),w=C(g(a,a),t,o,d),E=C(g(a,p),t,o,d),M=y.map((v,b)=>(E[b]-v*_[b])/(w[b]-v*v+.012)),F=_.map((v,b)=>v-M[b]*y[b]),H=C(M,t,o,d),Oe=C(F,t,o,d),Z=new Uint16Array(s*2);for(let v=0;v<s;v++)Z[v*2]=he(H[v]),Z[v*2+1]=he(Oe[v]);return{map:Z,w:t,h:o,gain:f,lift:m,black:i}}var ve=new Float32Array(1),j=new Uint32Array(ve.buffer);function he(t){ve[0]=t;let o=j[0]>>>16&32768,e=(j[0]>>>23&255)-112,r=j[0]&8388607;return e<=0?e<-10?o:o|(r|8388608)>>14-e:e>=31?o|31743:o|e<<10|r>>13}var U={photo:{kill:[1.2,1.2,1.2,1],boost:[.4,.25,.08,0],limit:.07,rest:[.3,.25,.15,.1],killC:[1.4,1.4,1.4,1.2],colour:1,knee:.86,tone:{lift:.32,target:.4,most:1.35,hold:0,black:.03}},night:{kill:[1.3,1.3,1.3,1.1],boost:[.45,.3,.1,0],limit:.07,rest:[.3,.25,.15,.1],killC:[1.6,1.6,1.6,1.4],colour:1,knee:.84,tone:{lift:1.1,target:.38,most:3.2,hold:0,black:.03}},plain:{kill:[1.2,1.2,1.2,1],boost:[0,0,0,0],limit:.07,rest:[.3,.25,.15,.1],killC:[1.4,1.4,1.4,1.2],colour:1,knee:1,tone:null}},st=[1,0,0,0,0,1,0,0,0,0,1,0],ge=(t,o,e)=>{let r=t.matrix||st;return{u_mirror:t.mirror?1:0,u_width:o,u_height:e,u_m0:[r[0],r[1],r[2],r[3]/255],u_m1:[r[4],r[5],r[6],r[7]/255],u_m2:[r[8],r[9],r[10],r[11]/255]}};function ye(t,o,{w:e,h:r,rect:s,gamma:i=1,matrix:a,mirror:c}){let n=k(t);t.resize(s.w,s.h),t.pass(n.plain,null,{u_src:t.upload(o,e,r),u_origin:[s.x,s.y],u_srcSize:[e,r],u_gamma:i,...ge({matrix:a,mirror:c},s.w,s.h)})}async function se(t,o,e={}){let r=k(t),s=e.look||U.photo,{W:i,H:a}=o,c=t.texture(i,a,"r16f"),n=t.texture(i/2,a/2,"rg16f");t.pass(r.resolveY,c,{u_y:o.y,u_c:o.c}),t.pass(r.resolveC,n,{u_c:o.c}),t.free(o.y);let u=X(t,r,c,5),l=X(t,r,n,4),f=await _e(t,r,u[5]),x={y:await Y(t,r,u,f,.12,1),c:await Y(t,r,l,f,.12,1)};e.check&&e.check();let m=ot(o.bands,x,o.frames),p=rt(f,s.tone||{lift:0,target:0,most:1,hold:0,black:0}),d=t.texture(p.w,p.h,"rg16f");t.data(d,p.map);let g=l[4];for(let _=3;_>=0;_--){let{w,h:E}=l[_],M=t.texture(z(w),z(E),"rg16f"),F=t.texture(w,E,"rg16f");t.pass(r.energy,M,{u_fine:l[_],u_coarse:l[_+1]}),t.pass(r.upC,F,{u_fine:l[_],u_coarse:l[_+1],u_done:g,u_energy:M,u_sum:o.c,u_luma:u[_+2],u_noise:m.c.flat(),u_kill:s.killC[_],u_band:_,u_size:[w,E]}),t.free(M,g),g=F}t.free(...l);let y=u[4];for(let _=3;_>=0;_--){let{w,h:E}=u[_],M=t.texture(z(w),z(E),"r16f");t.pass(r.energy,M,{u_fine:u[_],u_coarse:u[_+1]});let F={u_fine:u[_],u_coarse:u[_+1],u_done:y,u_energy:M,u_sum:o.c,u_noise:m.y.flat(),u_kill:s.kill[_],u_boost:s.boost[_],u_limit:s.limit,u_rest:s.rest[_],u_band:_,u_size:[w,E]};if(_>0){let H=t.texture(w,E,"r16f");t.pass(r.upY,H,F),y!==u[4]&&t.free(y),y=H}else t.resize(i,a),t.pass(r.final,null,{...F,u_chroma:g,u_map:d,u_black:p.black,u_colour:s.colour,u_knee:s.knee,...ge(e,i,a)}),t.free(...u,y,g,d,o.c),e.show&&e.show(t.canvas);t.free(M)}return{gain:p.gain,lift:p.lift,black:p.black,noise:m}}var it=W+`
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
out vec4 o;
void main() {
  vec3 c = seen(textureLod(u_src, (gl_FragCoord.xy + u_origin) / u_srcSize, 0.0).rgb);
  o = vec4(dot(c, vec3(0.299, 0.587, 0.114)), 0.0, 0.0, 1.0);
}`,nt=W+`
uniform sampler2D u_src; uniform vec2 u_origin, u_srcSize;
out vec4 o;
void main() {
  vec3 c = seen(textureLod(u_src, (gl_FragCoord.xy * 2.0 + u_origin) / u_srcSize, 0.0).rgb); // mean of 2x2 pixels
  float y = dot(c, vec3(0.299, 0.587, 0.114));
  o = vec4((c.b - y) / 1.772 + 0.50196, (c.r - y) / 1.402 + 0.50196, 0.0, 1.0);
}`,at=`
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
}`,ct=({radius:t,half:o,step:e})=>`
#define R ${t}
#define N ${2*t+1}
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
      ivec2 p = clamp(c + ivec2(x, y) * ${e}, ivec2(0), last);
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
}`,ut=`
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
}`,lt=`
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
}`,ft=`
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
}`,A=`
uniform sampler2D u_flow; uniform vec2 u_size, u_flowUv;
vec2 moved(vec2 p) { return p + textureLod(u_flow, p * u_flowUv, 0.0).xy; }`,ht=A+`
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
}`,pt=`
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
}`,mt=A+`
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
}`,dt=`
uniform sampler2D u_trust;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_trust, 0) - 1;
  float m = 1.0;
  for (int i = 0; i < 9; i++) m = min(m, texelFetch(u_trust, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).r);
  o = vec4(m, 0.0, 0.0, 1.0);
}`,we=`
float cubic(sampler2D t, vec2 p, vec2 size) {
  vec2 c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f)), w1 = 1.0 + f * f * (1.5 * f - 2.5), w2 = f * (0.5 + f * (2.0 - 1.5 * f)), w3 = f * f * (0.5 * f - 0.5);
  vec2 w = w1 + w2, a = (c - 1.0) / size, b = (c + w2 / w) / size, d = (c + 2.0) / size;
  vec4 e = vec4(w.x * w0.y, w0.x * w.y, w3.x * w.y, w.x * w3.y);
  float m = w.x * w.y;
  return (textureLod(t, b, 0.0).r * m + textureLod(t, vec2(b.x, a.y), 0.0).r * e.x + textureLod(t, vec2(a.x, b.y), 0.0).r * e.y
        + textureLod(t, vec2(d.x, b.y), 0.0).r * e.z + textureLod(t, vec2(b.x, d.y), 0.0).r * e.w) / (m + e.x + e.y + e.z + e.w);
}`,_t=A+we+`
uniform sampler2D u_cur, u_trust, u_drift; uniform float u_weight;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float w = u_weight * textureLod(u_trust, p / u_size, 0.0).r;
  o = vec4(w < 0.002 ? 0.0 : w * (cubic(u_cur, moved(p), u_size) + textureLod(u_drift, p / u_size, 0.0).r), 0.0, 0.0, 0.0);
}`,xt=A+`
uniform sampler2D u_curC, u_trust; uniform float u_weight;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  float w = u_weight * textureLod(u_trust, p / u_size, 0.0).r;
  o = w < 0.002 ? vec4(0.0) : vec4(w * textureLod(u_curC, moved(p) / u_size, 0.0).rg, w, 0.0);
}`,vt=`
uniform sampler2D u_t; uniform float u_count;
out vec4 o;
void main() { vec4 c = texelFetch(u_t, ivec2(gl_FragCoord.xy), 0); o = vec4(c.rg, u_count, 0.0); }`,gt=A+we+`
uniform sampler2D u_ref, u_cur, u_trust;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  o = vec4(textureLod(u_trust, p / u_size, 0.0).r * (cubic(u_cur, moved(p), u_size) - texelFetch(u_ref, ivec2(p), 0).r), 0.0, 0.0, 1.0);
}`,yt=A+`
uniform sampler2D u_refC, u_curC, u_trust;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  o = vec4(textureLod(u_trust, p / u_size, 0.0).r * (textureLod(u_curC, moved(p) / u_size, 0.0).rg - texelFetch(u_refC, ivec2(gl_FragCoord.xy), 0).rg), 0.0, 1.0);
}`,Ee=[{level:5,stride:4,radius:5,half:4,step:1},{level:3,stride:8,radius:3,half:4,step:2},{level:1,stride:16}];function ie(t){let o={splitY:t.compile("splitY",it),splitC:t.compile("splitC",nt),down:t.compile("down",te),detail:t.compile("detail",at),median:t.compile("median",lt),drift:t.compile("drift",ft),diff:t.compile("diff",ht),stats:t.compile("stats",pt),trust:t.compile("trust",mt),erode:t.compile("erode",dt),addY:t.compile("addY",_t),addC:t.compile("addC",xt),first:t.compile("first",vt),residueY:t.compile("residueY",gt),residueC:t.compile("residueC",yt)};for(let e of Ee)o["align"+e.level]=t.compile("align"+e.level,e.radius?ct(e):ut);return o}function wt(t){let o=Array.from({length:8},()=>[[],[],[]]);for(let i=0;i<t.length;i+=4){let a=t[i+3];if(!(a<3||a>250))for(let c=0;c<3;c++)o[a*8>>8][c].push(t[i+c])}let e=[.0012,8e-4,.002],r=o.map(i=>i.map((a,c)=>{if(a.length<24)return NaN;a.sort((u,l)=>u-l);let n=a[Math.floor(a.length*.3)]/255;return Math.max(e[c],n*n/8*1.2533*1.08)})),s=re(r,.01);for(let i=0;i<3;i++){let a=Math.min(.029,Math.max(.012,2.5*Math.min(...s.map(c=>c[i]))));for(let c of s)c[i]=Math.min(c[i],a)}for(let i of s)i[2]=Math.max(i[2],i[0]/2);return r}var I=class{constructor(o,{w:e,h:r,rect:s,gamma:i=1,range:a=[2.2,4.2],stay:c=2e-5,calm:n=.002}){this.g=o,this.p=ie(o),this.w=e,this.h=r,this.gamma=i,this.range=a,this.stay=c,this.calm=n,this.x=Math.max(0,Math.round(s.x)),this.y=Math.max(0,Math.round(s.y)),this.W=Math.floor(Math.min(s.w,e-this.x)/2)*2,this.H=Math.floor(Math.min(s.h,r-this.y)/2)*2,this.steps=Ee.filter(u=>Math.min(this.W,this.H)>>u.level>=8),this.used=0,this.sigma=null,this.bands=null,this.flow=null}split(o){let{g:e,p:r,W:s,H:i}=this,a={u_src:e.upload(o,this.w,this.h),u_origin:[this.x,this.y],u_srcSize:[this.w,this.h],u_gamma:this.gamma},c={y:e.texture(s,i,"r8"),c:e.texture(s/2,i/2,"rg8"),l:[]};e.pass(r.splitY,c.y,a),e.pass(r.splitC,c.c,a);let n=c.y;for(let u=1;u<=this.steps[0].level;u++){let l=e.texture(n.w+1>>1,n.h+1>>1,u===1?"r8":"r16f");e.pass(r.down,l,{u_t:n}),c.l[u]=n=l}return c.bytes=c.y.bytes+c.c.bytes+c.l.reduce((u,l)=>u+l.bytes,0),c}drop(o){this.g.free(o.y,o.c,...o.l)}async sharpest(o){let{g:e,p:r}=this,s=o.map(n=>{let u=e.texture(16,16,"rgba8",!0);return e.pass(r.detail,u,{u_half:n.l[1]||n.y}),u}),i=[];for(let n of s)i.push(await e.read(n));e.free(...s);let a=i.map(n=>n.reduce((u,l,f)=>f%4?u:u+l*l,0)),c=0;for(let n=1;n<a.length;n++)a[n]>a[c]*1.03&&(c=n);return this.best=c,c}begin(o){let{g:e,p:r,W:s,H:i}=this;this.ref=o,this.sumY=e.texture(s,i,"r16f"),this.sumC=e.texture(s/2,i/2,"rgba16f"),e.pass(r.first,this.sumY,{u_t:o.y,u_count:0}),e.pass(r.first,this.sumC,{u_t:o.c,u_count:1}),this.used=1}_align(o){let{g:e,p:r,W:s,H:i}=this,a=this.flow,c=this.flowUv;for(let n of this.steps){let u=this.ref.l[n.level],l=1<<n.level,f=n.stride*l,x=Math.ceil(s/f),m=Math.ceil(i/f),p=e.texture(x,m,"rgba16f"),d=e.texture(x,m,"rgba16f");e.pass(r["align"+n.level],p,{u_ref:u,u_cur:o.l[n.level],u_prev:a||u,u_scale:l,u_stride:f,u_prevUv:c||[0,0],u_known:a?1:0,u_stay:this.stay,u_calm:this.calm}),e.pass(r.median,d,{u_flow:p}),e.free(p,a),a=d,c=[1/(f*x),1/(f*m)]}this.flow=a,this.flowUv=c}async add(o,e=1){try{await this._add(o,e),this.used++}finally{this.drop(o)}}async _add(o,e){let{g:r,p:s,W:i,H:a,ref:c}=this;this._align(o);let n={u_flow:this.flow,u_flowUv:this.flowUv,u_size:[i,a]},u=r.texture(4,4,"r16f"),l=Math.min(3,o.l.length-1);r.pass(s.drift,u,{...n,u_ref:c.l[l],u_cur:o.l[l]});let f=r.texture(i/2,a/2,"rgba8"),x=r.texture(Math.ceil(i/4),Math.ceil(a/4),"rgba8"),m=r.texture(Math.ceil(i/8),Math.ceil(a/8),"rgba8");if(r.pass(s.diff,f,{...n,u_ref:c.y,u_cur:o.y,u_refC:c.c,u_curC:o.c,u_drift:u}),r.pass(s.down,x,{u_t:f}),r.pass(s.down,m,{u_t:x}),!this.sigma){let g=r.texture(i/16,a/16,"rgba8",!0);r.pass(s.stats,g,{u_diff:f,u_wide:m}),this.sigma=wt(await r.read(g)),r.free(g)}let p=r.texture(i/2,a/2,"r8"),d=r.texture(i/2,a/2,"r8");if(r.pass(s.trust,p,{...n,u_diff:f,u_wide:m,u_sigma:this.sigma.flatMap(g=>[...g,0]),u_range:this.range}),r.pass(s.erode,d,{u_trust:p}),r.free(f,x,m,p),!this.bands){let g=r.texture(i,a,"r16f"),y=r.texture(i/2,a/2,"rg16f");r.pass(s.residueY,g,{...n,u_ref:c.y,u_cur:o.y,u_trust:d}),r.pass(s.residueC,y,{...n,u_refC:c.c,u_curC:o.c,u_trust:d}),this.bands=await xe(r,g,y,c.l[c.l.length-1])}r.pass(s.addY,this.sumY,{...n,u_cur:o.y,u_trust:d,u_drift:u,u_weight:e},!0),r.pass(s.addC,this.sumC,{...n,u_curC:o.c,u_trust:d,u_weight:e},!0),r.free(u,d)}get grain(){return this.bands?this.bands.y[3][0]*255:0}release(){this.ref&&this.drop(this.ref),this.g.free(this.flow,this.sumY,this.sumC),this.ref=this.flow=null}result(){return this.drop(this.ref),this.g.free(this.flow),this.ref=this.flow=null,{y:this.sumY,c:this.sumC,W:this.W,H:this.H,frames:this.used,bands:this.bands}}};var be=t=>String(t).padStart(2,"0"),T=t=>[4,1,[t>>>24,t>>>16&255,t>>>8&255,t&255]],P=t=>[3,1,[t>>>8&255,t&255]],Me=(t,o)=>[5,1,[...T(t)[2],...T(o)[2]]],ne=t=>[7,t.length,t],B=t=>Array.from(t,o=>o.charCodeAt(0)),V=t=>[2,t.length+1,[...B(t),0]];function Se(t,o){let e=[o.length>>8,o.length&255],r=[],s=t+2+o.length*12+4;for(let[i,[a,c,n]]of o)e.push(i>>8,i&255,0,a,...T(c)[2]),n.length>4?(e.push(...T(s+r.length)[2]),r.push(...n),r.length&1&&r.push(0)):e.push(...n,...[0,0,0,0].slice(n.length));return[...e,0,0,0,0,...r]}function Et({created:t,offsetMinutes:o,w:e,h:r,software:s="",orientation:i=1,colorSpace:a=1,scene:c=0}){if(!(t>=0&&t<2533707648e5))throw new RangeError("exif: bad capture time");let n=Math.round(o??-new Date(t).getTimezoneOffset());if(!(Math.abs(n)<1440))throw new RangeError("exif: bad time zone");if(!(e>0&&r>0&&e<=65535&&r<=65535))throw new RangeError("exif: bad size");let u=new Date(t+n*6e4).toISOString(),l=V(u.slice(0,10).replace(/-/g,":")+" "+u.slice(11,19)),f=V(u.slice(20,23)),x=V((n<0?"-":"+")+be(Math.trunc(Math.abs(n)/60))+":"+be(Math.abs(n)%60)),m=String(s).replace(/[^\x20-\x7e]/g,"?").slice(0,63),p=_=>Se(8,[[274,P(i)],[282,Me(72,1)],[283,Me(72,1)],[296,P(2)],...m?[[305,V(m)]]:[],[306,l],[531,P(1)],[34665,T(_)]]),d=8+p(0).length,g=[77,77,0,42,0,0,0,8,...p(d),...Se(d,[[36864,ne(B("0232"))],[36867,l],[36868,l],[36880,x],[36881,x],[36882,x],[37121,ne([1,2,3,0])],[37520,f],[37521,f],[37522,f],[40960,ne(B("0100"))],[40961,P(a)],[40962,T(e)],[40963,T(r)],[41990,P(c)]])],y=8+g.length;return Uint8Array.from([255,225,y>>8,y&255,...B("Exif"),0,0,...g])}var bt=new Set([271,272,33434,34853,36867,36868,37500]);function Mt(t){let o={capture:!1,orientation:1,colorSpace:0};try{let e=t.getUint16(0)===18761,r=(s,i)=>{let a=t.getUint16(s,e);for(let c=0;c<a;c++){let n=s+2+c*12,u=t.getUint16(n,e);bt.has(u)?o.capture=!0:u===274?o.orientation=t.getUint16(n+8,e):u===40961?o.colorSpace=t.getUint16(n+8,e):u===34665&&i&&r(t.getUint32(n+8,e),!1)}};r(t.getUint32(4,e),!0)}catch{}return o.orientation>=1&&o.orientation<=8||(o.orientation=1),o}var D=t=>new TypeError("exif: "+t);function St(t){if(t.length<4||t[0]!==255||t[1]!==216||t[2]!==255)throw D("not a JPEG");let o=new DataView(t.buffer,t.byteOffset,t.byteLength),e={at:2,end:2,w:0,h:0,old:null,wide:!1},r=(s,i)=>B(i).every((a,c)=>t[s+4+c]===a);for(let s=2,i=!0;;){if(s+4>t.length)return{need:s+4};if(t[s]!==255)throw D("damaged JPEG");let a=t[s+1];if(a===255){s++;continue}if(a===218)break;let c=s+2+o.getUint16(s+2);if(a<192||a>=208&&a<=217||c<s+4)throw D("damaged JPEG");if(c>t.length)return{need:c+4};if(a===224&&i&&(r(s,"JFIF\0")||r(s,"JFXX\0")))e.at=e.end=c;else{if(i=!1,a===225&&!e.old&&r(s,"Exif\0\0")&&(e.old=Mt(new DataView(t.buffer,t.byteOffset+s+10,Math.max(0,c-s-10))),e.at=s,e.end=c),a===226&&r(s,"ICC_PROFILE\0")&&t[s+16]===1){let n=String.fromCharCode(...t.subarray(s,Math.min(c,s+4096))).replace(/\0/g,"");e.wide=(/sRGB|P3/.exec(n)||[])[0]!=="sRGB"}a>=192&&a<=207&&a!==196&&a!==200&&a!==204&&(e.h=o.getUint16(s+5),e.w=o.getUint16(s+7))}s=c}if(!e.w||!e.h)throw D("damaged JPEG");return e}async function Le(t,o){for(;;){let e=new Uint8Array(await(o<t.size?t.slice(0,o):t).arrayBuffer()),r=St(e);if(!r.need)return{b:e,r};if(r.need>t.size)throw D("truncated JPEG");o=Math.min(t.size,r.need+4096)}}var Fe=t=>Le(t,Math.min(t.size,4096)).then(({r:o})=>({w:o.w,h:o.h}),()=>null);async function Te(t,o,{parts:e=!1}={}){let{b:r,r:s}=await Le(t,e?Math.min(t.size,4096):t.size);if(s.old&&s.old.capture)return t;let i=Et({...o,w:s.w,h:s.h,orientation:s.old?s.old.orientation:1,colorSpace:s.old&&s.old.colorSpace||(s.wide?65535:1)}),a=e?[t.slice(0,s.at),i,t.slice(s.end)]:[r.subarray(0,s.at),i,r.subarray(s.end)];return new Blob(a,{type:"image/jpeg"})}var Lt=3,Ft=360,Tt=12e7,Ct=1e3,h=null,L=!1,S=new Map,Ce=Promise.resolve(),ze=Promise.resolve(),ke="",De=[],K=!1,Re=0,O=t=>String(t&&t.message||t).slice(0,300);function $(t){L||(L=!0,postMessage({t:"lost",why:O(t)}))}var zt={async start(){try{let t=new OffscreenCanvas(1,1);t.addEventListener("webglcontextlost",()=>$("graphics context lost")),h=new G(t),ie(h),k(h),h.compile("size",Be),await h.ready();let o=performance.now();await It(),postMessage({t:"ready",ok:!0,ms:Math.round(performance.now()-o),max:h.maxSize})}catch(t){L=!0,postMessage({t:"ready",ok:!1,why:O(t),lost:!!h&&h.lost})}},open(t){K=!1;let o={...t,rect:kt(t.rect,t.w,t.h),parts:[],got:0,wake(){}};S.set(t.id,o),t.look==="plain"?Ae(o):Ce=Ce.then(()=>Ae(o))},frame({id:t,frame:o}){let e=S.get(t);try{if(!e||e.closed||L)return;e.look==="plain"?e.picture=At(e,o):(e.burst||(e.burst=new I(h,e)),e.parts.push(e.burst.split(o)),e.size||(e.size=ae(e)))}catch(r){h.lost||r.fatal?$(r):e.bad=r}finally{o.close(),De.push({t:"took",id:t,n:e?++e.got:0}),ce(),e&&e.wake()}},proof({id:t,coming:o,picture:e=null}){let r=S.get(t);r&&!r.dropped?(r.waiting=!!o,r.proof=e,r.wake()):e&&e.close()},close({id:t}){let o=S.get(t);o&&(o.closed=!0,o.wake())},drop({id:t}){let o=S.get(t);o&&(o.dropped=o.closed=!0,o.wake())},encode(t){ze=ze.then(async()=>{try{let{width:o,height:e}=t.picture,r=new OffscreenCanvas(o,e);r.getContext("2d",{alpha:!1}).drawImage(t.picture,0,0),t.picture.close();let[s,i]=await Promise.all([Ue(r,o,e,t),Pe(Ie(r,o,e))]);r.width=r.height=1,postMessage({t:"done",id:t.id,blob:s,thumb:i,w:o,h:e,info:{}})}catch(o){postMessage({t:"failed",id:t.id,why:O(o)})}})},async colour({frame:t,w:o,h:e,seen:r,known:s}){let i={t:"colour"};K=!1;try{if(L)return;let a=h.upload(t,o,e),c=ae({w:o,h:e}),n=h.texture(r.w,r.h,"rgba8",!0);h.pass(k(h).mean,n,{u_t:a,u_size:[n.w,n.h]});let u=await h.read(n);h.free(n),Object.assign(i,Ut(u,r.px,s)),await Promise.all([c,h.settled()]),i.size=o+"x"+e}catch(a){if(h.lost||a.fatal)return $(a);i.why=O(a)}finally{t.close(),J()}postMessage(i)},rest(){K=!0,J()}};onmessage=({data:t})=>zt[t.t](t);function ce(){let t=0;for(let o of S.values())for(let e of o.parts)t+=e.bytes;if(t<Tt)for(let o of De.splice(0))postMessage(o)}function J(t=K){clearTimeout(Re),!(S.size||L||!h)&&(t?h.reset():Re=setTimeout(()=>J(!0),Ct))}function kt(t,o,e){let r=(c,n)=>Math.max(2,Math.min(Math.floor(c/2),n>>1)*2),s=r(t.w,o),i=r(t.h,e),a=(c,n)=>Math.max(0,Math.min(Math.round(c/2)*2,n&-2));return{x:a(t.x,o-s),y:a(t.y,e-i),w:s,h:i}}function ae({w:t,h:o}){if(ke===t+"x"+o)return Promise.resolve();let e=h.texture(1,1,"rgba8",!0);h.pass(h.compile("size",Be),e,{u_src:h.input});let r=h.read(e).then(s=>{if(h.free(e),s[0]*256+s[1]!==t||s[2]*256+s[3]!==o)throw new Error("camera frames arrive turned");ke=t+"x"+o});return r.catch(()=>{}),r}var ue=new Error("nobody wants this photo any more");async function Q(t,o){for(;;){if(t.dropped)throw ue;if(L||o())return;await new Promise(e=>{t.wake=e})}}async function Ae(t){try{if(t.look==="plain"){if(await Q(t,()=>t.picture||t.closed),!t.picture)throw t.bad||new Error("no frame arrived")}else await Rt(t);await Dt(t,await t.picture)}catch(o){h.lost||o.fatal?$(o):o!==ue&&postMessage({t:"failed",id:t.id,why:O(o)})}finally{S.delete(t.id),t.proof&&t.proof.close(),t.burst&&!L&&(t.parts.forEach(o=>t.burst.drop(o)),t.burst.release()),ce(),J()}}async function Rt(t){let o=performance.now(),e=Math.min(Lt,t.most);if(await Q(t,()=>t.parts.length>=e||t.closed),!t.parts.length)throw t.bad||new Error("no frame arrived");await t.size;let r=t.burst,s=n=>t.parts.splice(n,1)[0];for(r.begin(s(t.parts.length>1?await r.sharpest(t.parts.slice(0,e)):0));ce(),await Q(t,()=>t.parts.length||t.closed),!!t.parts.length;)if(await r.add(s(0)),await h.done(),postMessage({t:"step",id:t.id}),r.used===2){let n=Math.max(t.least,Math.min(t.most,Math.ceil((r.grain/1.6)**2)));postMessage({t:"want",id:t.id,n})}let i=r.result(),a=performance.now();h.trim(),h.dropInput();let{gain:c}=await se(h,i,{look:U[t.look]||U.photo,matrix:t.matrix,mirror:t.mirror,check:()=>{if(t.dropped)throw ue},show:()=>{t.picture=Ne(t)}});t.info={frames:r.used,best:r.best||0,grain:+r.grain.toFixed(1),gain:+c.toFixed(2),merge:Math.round(a-o),finish:Math.round(performance.now()-a)},postMessage({t:"step",id:t.id})}function At(t,o){ye(h,o,t);let e=ae(t);return o.close(),Promise.all([Ne(t),e]).then(([r])=>r)}async function Ne(t){let o=performance.now(),{w:e,h:r}=t.rect;h.trim(),h.dropInput();let s=Ie(h.canvas,e,r),i=t.out==="picture"?h.canvas.transferToImageBitmap():null;try{let[a,c]=await Promise.all([i?void 0:Ue(h.canvas,e,r,t),i?void 0:Pe(s),h.settled()]);return{w:e,h:r,blob:a,thumb:c,picture:i,preview:s,encode:Math.round(performance.now()-o)}}catch(a){throw i&&i.close(),a}}async function Dt(t,{preview:o,encode:e,...r}){let s={...t.info,encode:e,peak:Math.round(h.peak/1e6)};if(h.peak=h.bytes,t.waiting&&await Promise.race([Q(t,()=>!t.waiting),new Promise(i=>setTimeout(i,1500))]),t.proof&&(s.match=+Nt(o,t.proof).toFixed(3),s.match<.75))throw r.picture&&r.picture.close(),new Error("the picture does not match the shutter frame ("+s.match+")");postMessage({t:"done",id:t.id,...r,info:s},r.picture?[r.picture]:[])}async function Ue(t,o,e,{quality:r,meta:s}){let i=await t.convertToBlob({type:"image/jpeg",quality:r}),a=i&&await Fe(i);if(!i||i.type!=="image/jpeg"||i.size<100+o*e/2e3||a&&(a.w!==o||a.h!==e))throw new Error("Could not encode image");if(!s)return i;try{return await Te(i,s)}catch{return i}}function Ie(t,o,e){let r=Math.min(1,Ft/Math.max(o,e)),s=new OffscreenCanvas(Math.max(1,Math.round(o*r)),Math.max(1,Math.round(e*r))),i=s.getContext("2d",{alpha:!1});return i.imageSmoothingQuality="high",i.drawImage(t,0,0,s.width,s.height),s}var Pe=t=>t.convertToBlob({type:"image/jpeg",quality:.75});function Nt(...t){let[e,r]=t.map(i=>{let a=new OffscreenCanvas(24,24).getContext("2d",{alpha:!1,willReadFrequently:!0});a.imageSmoothingQuality="high",a.drawImage(i,0,0,24,24);let c=a.getImageData(0,0,24,24).data,n=Array.from({length:576},(l,f)=>.299*c[f*4]+.587*c[f*4+1]+.114*c[f*4+2]),u=n.reduce((l,f)=>l+f,0)/n.length;return n.map(l=>l-u)}),s=(i,a)=>i.reduce((c,n,u)=>c+n*a[u],0);return s(r,r)/r.length<4?1:s(e,r)/Math.sqrt(s(e,e)*s(r,r)+1e-9)}function Ut(t,o,e=1){let r=[];for(let n=0;n<t.length;n++)n%4!==3&&t[n]>6&&t[n]<249&&o[n]<253&&r.push([t[n]/255,o[n]/255]);if(r.length<200)return{};let s=[e,1,1.96,2.22].map(n=>({gamma:n,off:r.reduce((u,[l,f])=>u+Math.abs(pe(l,n)-f),0)/r.length})),i=Math.min(...s.map(n=>n.off)),{gamma:a,off:c}=s.find(n=>n.off<=i+.0015);return{gamma:i<.04?a:void 0,off:+c.toFixed(4)}}var Be=`
uniform sampler2D u_src;
out vec4 o;
void main() { ivec2 s = textureSize(u_src, 0); o = vec4(s.x / 256, s.x % 256, s.y / 256, s.y % 256) / 255.0; }`;async function It(){let e=(u,l,f)=>{let x=new Uint8ClampedArray(368640),m=f;for(let p=0;p<320;p++)for(let d=0;d<288;d++){let g=d+u,y=p+l,_=(p*288+d)*4;m=m*1103515245+12345&2147483647;let w=(m>>12)%33-16,E=24*Math.sin(g/5)*Math.cos(y/7)+20*Math.sin((g+y)/23);x[_]=(g>144?190:70)+E+w,x[_+1]=120+E+w,x[_+2]=(y>160?180:60)+E+w,x[_+3]=255}return new ImageData(x,288,320)},r=new I(h,{w:288,h:320,rect:{x:0,y:0,w:288,h:320}});r.begin(r.split(e(0,0,1))),await r.add(r.split(e(3,-2,2))),await r.add(r.split(e(-4,1,3)));let s;await se(h,r.result(),{look:U.photo,show:u=>{let f=new OffscreenCanvas(288,320).getContext("2d",{alpha:!1,willReadFrequently:!0});f.drawImage(u,0,0),s=f.getImageData(0,0,288,320).data}}),r.release(),h.reset();let i=(u,l)=>{let f=[0,0,0];for(let x=l;x<l+60;x++)for(let m=u;m<u+60;m++)for(let p=0;p<3;p++)f[p]+=s[(x*288+m)*4+p]/3600;return f},a=i(20,20),c=i(208,20),n=i(20,240);if(!(c[0]-a[0]>60&&n[2]-a[2]>60&&Math.abs(c[2]-a[2])<25&&Math.abs(n[0]-a[0])<25))throw new Error("self test: "+[a,c,n].map(u=>u.map(Math.round).join(",")).join(" "))}})();

import{a as Y,b as K,d as V,e as Q,f as X,g as O,h as Z,i as J,j as tt,k as et,l as st,m as ot}from"./chunk-EHTVZZ4X.js";import{a as B,c as $,f as j,h as H}from"./chunk-T5MD67F6.js";import{a as it}from"./chunk-N56432UX.js";import"./chunk-UKQAVBBY.js";import"./chunk-476ZUILE.js";var ct="const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);",U=`
uniform float u_seed;
float dither() { vec3 q = fract(vec3(gl_FragCoord.xyx + u_seed * vec3(7.13, 3.71, 7.13)) * 0.1031); q += dot(q, q.yzx + 33.33); return (fract((q.x + q.y) * q.z) - 0.5) / 255.0; }`,mt=ct+`
uniform sampler2D u_src;
out vec4 o;
void main() { o = vec4(dot(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).rgb, LUMA), 0.0, 0.0, 1.0); }`,pt=ct+`
uniform sampler2D u_src; uniform vec2 u_size;
out vec4 o;
void main() {
  vec3 c = textureLod(u_src, gl_FragCoord.xy * 2.0 / u_size, 0.0).rgb; // mean of 2x2 pixels
  float y = dot(c, LUMA);
  o = vec4((c.b - y) / 1.8556 + 0.50196, (c.r - y) / 1.5748 + 0.50196, 0.0, 1.0);
}`,xt=`
uniform sampler2D u_t;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_t, 0)), p = gl_FragCoord.xy * 2.0;
  o = 0.25 * (textureLod(u_t, (p + vec2(-0.75, -0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, -0.75)) * px, 0.0)
            + textureLod(u_t, (p + vec2(-0.75, 0.75)) * px, 0.0) + textureLod(u_t, (p + vec2(0.75, 0.75)) * px, 0.0));
}`,nt=n=>`
#define R ${n}
#define N ${2*n+1}
uniform sampler2D u_new, u_old, u_hint;
uniform float u_scale;  // full-size pixels per pixel of this level
uniform float u_stride; // distance between tiles in full-size pixels
uniform vec2 u_hintUv;  // full-size position -> coordinate in u_hint
uniform float u_known, u_stay;
out vec4 o;
void main() {
  ivec2 last = textureSize(u_new, 0) - 1;
  vec2 centre = gl_FragCoord.xy * u_stride;
  vec2 start = u_known * textureLod(u_hint, centre * u_hintUv, 0.0).xy / u_scale;
  ivec2 base = ivec2(floor(start + 0.5)), c = ivec2(floor(centre / u_scale));
  float cost[N * N];
  for (int i = 0; i < N * N; i++) cost[i] = 0.0;
  for (int y = -4; y < 4; y++) {
    for (int x = -4; x < 4; x++) {
      ivec2 p = clamp(c + ivec2(x, y), ivec2(0), last);
      float r = texelFetch(u_new, p, 0).r;
      for (int i = 0; i < N * N; i++) {
        float d = texelFetch(u_old, clamp(p + base + ivec2(i % N - R, i / N - R), ivec2(0), last), 0).r - r;
        cost[i] += min(d * d, 0.02);
      }
    }
  }
  float low = 1e9;
  int best = 0;
  for (int i = 0; i < N * N; i++) {
    vec2 d = vec2(base + ivec2(i % N - R, i / N - R)) - start;
    cost[i] = cost[i] / 64.0 + u_stay * dot(d, d); // without texture, trust the coarser level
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
}`,_t=`
uniform sampler2D u_new, u_old, u_hint;
uniform float u_scale, u_stride, u_calm, u_soft;
uniform vec2 u_hintUv, u_hintStep;
out vec4 o;
void main() {
  vec2 px = 1.0 / vec2(textureSize(u_new, 0)), centre = gl_FragCoord.xy * u_stride, c = floor(centre / u_scale) + 0.5, d0 = vec2(0.0);
  float low = 1e9;
  for (int k = 0; k < 6; k++) {
    vec2 at = k == 0 ? vec2(0.0) : k < 5 ? vec2(k == 1 || k == 3 ? -0.75 : 0.75, k < 3 ? -0.75 : 0.75) : vec2(0.0);
    vec2 v = k == 5 ? vec2(0.0) : textureLod(u_hint, centre * u_hintUv + at * u_hintStep, 0.0).xy / u_scale;
    float s = 0.0;
    for (int i = 0; i < 32; i++) {
      vec2 p = c + vec2(float(i % 4) * 4.0 - 7.0 + float((i / 4) % 2) * 2.0, float(i / 4) * 2.0 - 7.0);
      s += min(abs(textureLod(u_old, (p + v) * px, 0.0).r - textureLod(u_new, p * px, 0.0).r), 0.1);
    }
    s = s * (k == 0 ? 0.9 : 1.0) + (k == 0 ? 0.0 : 0.02); // in doubt the smooth field
    if (s < low) { low = s; d0 = v; }
  }
  vec2 d = d0;
  float sure = 0.0;
  for (int round = 0; round < 3; round++) {
    vec3 m = vec3(u_calm, 0.0, u_calm);
    vec2 r = vec2(0.0);
    for (int i = 0; i < 64; i++) {
      int y = i / 8;
      vec2 p = c + vec2(float(i % 8) * 3.0 - 11.25 + float(y % 2) * 1.5, float(y) * 3.0 - 10.5), q = p + d;
      vec2 g = 0.5 * vec2(textureLod(u_old, (q + vec2(1.0, 0.0)) * px, 0.0).r - textureLod(u_old, (q - vec2(1.0, 0.0)) * px, 0.0).r,
                          textureLod(u_old, (q + vec2(0.0, 1.0)) * px, 0.0).r - textureLod(u_old, (q - vec2(0.0, 1.0)) * px, 0.0).r);
      float t = textureLod(u_old, q * px, 0.0).r - textureLod(u_new, p * px, 0.0).r;
      float w = u_soft / (u_soft + t * t); // what does not move with the tile counts less
      m += w * vec3(g.x * g.x, g.x * g.y, g.y * g.y);
      r += w * g * t;
    }
    float det = m.x * m.z - m.y * m.y, tr = m.x + m.z;
    d -= vec2(m.z * r.x - m.y * r.y, m.x * r.y - m.y * r.x) / max(det, 1e-12);
    d = clamp(d, d0 - 1.5, d0 + 1.5);
    sure = det / max(tr, 1e-9) - 0.5 * u_calm;
  }
  o = vec4(d * u_scale, max(sure, 0.0), 1.0);
}`,T=`
uniform sampler2D u_flow; uniform vec2 u_size, u_flowUv;
vec2 moved(vec2 p) { return p + textureLod(u_flow, p * u_flowUv, 0.0).xy; }`,wt=T+`
uniform sampler2D u_new, u_old;
out vec4 o;
void main() {
  float s = 0.0, n = 0.0;
  for (int i = 0; i < 256; i++) {
    vec2 p = (floor(gl_FragCoord.xy) + (vec2(i % 16, i / 16) + 0.5) / 16.0) * 0.25 * u_size;
    float a = textureLod(u_new, p / u_size, 0.0).r, d = a - textureLod(u_old, moved(p) / u_size, 0.0).r;
    float w = max(0.0, 1.0 - d * d * 400.0) * step(a, 0.97);
    s += w * d; n += w;
  }
  o = vec4(clamp(s / max(n, 32.0), -0.03, 0.03), 0.0, 0.0, 1.0);
}`,vt=T+`
uniform sampler2D u_new, u_old, u_newC, u_oldC, u_drift;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0, q = moved(p) / u_size;
  p /= u_size;
  float a = textureLod(u_new, p, 0.0).r;
  float dy = textureLod(u_old, q, 0.0).r + textureLod(u_drift, p, 0.0).r - a;
  vec2 dc = abs(textureLod(u_oldC, q, 0.0).rg - textureLod(u_newC, p, 0.0).rg);
  o = vec4(0.50196 + 4.0 * dy, 4.0 * abs(dy), 4.0 * max(dc.r, dc.g), a);
}`,gt=`
uniform sampler2D u_diff, u_wide; uniform float u_cell;
out vec4 o;
void main() {
  vec2 b = floor(gl_FragCoord.xy) * u_cell, size = vec2(textureSize(u_diff, 0));
  vec4 s = vec4(0.0);
  for (int i = 0; i < 16; i++) {
    vec2 uv = (b + (vec2(i % 4, i / 4) + 0.25) * 0.25 * u_cell) / size;
    vec4 a = textureLod(u_diff, uv, 0.0);
    s += vec4(a.g, abs(textureLod(u_wide, uv, 0.0).r - 0.50196), a.b, a.a);
  }
  s /= 16.0;
  o = vec4(sqrt(s.rgb * 2.0), s.a); // the root gives small differences finer steps
}`,yt=`
uniform sampler2D u_flow; uniform float u_unit;
out vec4 o;
void main() {
  vec4 f = texelFetch(u_flow, ivec2(gl_FragCoord.xy), 0);
  vec2 v = clamp(floor(f.xy / u_unit * 16.0 + 2048.5), 0.0, 4095.0), hi = floor(v / 256.0);
  o = vec4(v - hi * 256.0, hi.x * 16.0 + hi.y, floor(255.0 * f.z / (f.z + 0.02) + 0.5)) / 255.0;
}`,bt=T+`
uniform sampler2D u_diff, u_wide;
uniform vec4 u_sigma[8]; // noise per brightness step: fine, coarse, colour
uniform vec2 u_range; uniform float u_edge;
out vec4 o;
void main() {
  vec2 size = vec2(textureSize(u_diff, 0)), uv = gl_FragCoord.xy / size, px = 1.0 / size;
  // mean over about 4x4 pixels: a single noisy one proves nothing
  vec4 a = 0.25 * (textureLod(u_diff, uv + px * vec2(-1.0, -0.5), 0.0) + textureLod(u_diff, uv + px * vec2(0.5, -1.0), 0.0)
                 + textureLod(u_diff, uv + px * vec2(1.0, 0.5), 0.0) + textureLod(u_diff, uv + px * vec2(-0.5, 1.0), 0.0));
  vec4 b = textureLod(u_wide, uv, 0.0);
  float k = clamp(a.a * 8.0 - 0.5, 0.0, 7.0);
  int i = int(k);
  vec4 s = mix(u_sigma[i], u_sigma[min(i + 1, 7)], fract(k));
  // A small misalignment on an edge is not motion: allow for it.
  float gx = textureLod(u_diff, uv + vec2(px.x, 0.0), 0.0).a - textureLod(u_diff, uv - vec2(px.x, 0.0), 0.0).a;
  float gy = textureLod(u_diff, uv + vec2(0.0, px.y), 0.0).a - textureLod(u_diff, uv - vec2(0.0, px.y), 0.0).a;
  float edge = u_edge * (gx * gx + gy * gy);
  vec3 d = 0.25 * vec3(a.g, abs(b.r - 0.50196), b.b);
  vec3 n = d / sqrt(s.xyz * s.xyz + edge * vec3(1.0, 0.0625, 0.0625));
  vec2 q = moved(gl_FragCoord.xy * 2.0);
  float inside = step(1.0, min(min(q.x, q.y), min(u_size.x - q.x, u_size.y - q.y)));
  o = vec4((1.0 - smoothstep(u_range.x, u_range.y, max(n.x, max(n.y, n.z)))) * inside, 0.0, 0.0, 1.0);
}`,Mt=T+`
uniform sampler2D u_trust, u_count; uniform float u_most, u_first;
out vec4 o;
void main() {
  ivec2 c = ivec2(gl_FragCoord.xy), last = textureSize(u_trust, 0) - 1;
  float m = 1.0;
  for (int i = 0; i < 9; i++) m = min(m, texelFetch(u_trust, clamp(c + ivec2(i % 3 - 1, i / 3 - 1), ivec2(0), last), 0).r); // the rim of a moving thing is left out as well
  float n = 32.0 * textureLod(u_count, moved(gl_FragCoord.xy * 2.0) / u_size, 0.0).r;
  o = vec4((u_first > 0.5 ? 1.0 : 1.0 + m * min(n, u_most - 1.0)) / 32.0, 0.0, 0.0, 1.0);
}`,W=`
vec4 cubic(sampler2D t, vec2 p, vec2 size, float a) {
  vec2 c = floor(p - 0.5) + 0.5, f = p - c;
  vec2 w0 = a * f * (1.0 + f * (f - 2.0)), w1 = 1.0 + f * f * ((a + 2.0) * f - (a + 3.0)), w3 = a * f * f * (1.0 - f), w2 = 1.0 - w0 - w1 - w3;
  vec2 w = w1 + w2, l = (c - 1.0) / size, m = (c + w2 / w) / size, r = (c + 2.0) / size;
  vec4 e = vec4(w.x * w0.y, w0.x * w.y, w3.x * w.y, w.x * w3.y);
  float k = w.x * w.y;
  return (textureLod(t, m, 0.0) * k + textureLod(t, vec2(m.x, l.y), 0.0) * e.x + textureLod(t, vec2(l.x, m.y), 0.0) * e.y
        + textureLod(t, vec2(r.x, m.y), 0.0) * e.z + textureLod(t, vec2(m.x, r.y), 0.0) * e.w) / (k + e.x + e.y + e.z + e.w);
}`,zt=T+W+U+`
uniform sampler2D u_new, u_old, u_count, u_drift; uniform float u_most, u_sharp;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy;
  float n = min(32.0 * textureLod(u_count, p / u_size, 0.0).r, u_most), y = texelFetch(u_new, ivec2(p), 0).r;
  if (n > 1.01) y += (1.0 - 1.0 / n) * (cubic(u_old, moved(p), u_size, u_sharp).r + textureLod(u_drift, p / u_size, 0.0).r - y);
  o = vec4(y + dither(), 0.0, 0.0, 1.0);
}`,kt=T+W+U+`
uniform sampler2D u_new, u_old, u_count; uniform float u_most;
out vec4 o;
void main() {
  vec2 p = gl_FragCoord.xy * 2.0;
  float n = min(32.0 * textureLod(u_count, p / u_size, 0.0).r, u_most);
  vec2 c = texelFetch(u_new, ivec2(gl_FragCoord.xy), 0).rg;
  if (n > 1.01) c += (1.0 - 1.0 / n) * (cubic(u_old, moved(p) * 0.5, u_size * 0.5, -0.5).rg - c);
  o = vec4(c + dither(), n / 32.0, 1.0);
}`,Lt=W+U+`
uniform sampler2D u_y, u_c;
uniform vec2 u_size;
uniform vec3 u_vx, u_vy; // output pixel -> input pixel, from the middle of the picture
uniform vec4 u_noise[8];
uniform float u_boost, u_limit, u_rest;
uniform vec4 u_tone; // black point, gain, lift of the shadows, 1: use them
out vec4 o;
void main() {
  vec3 q = vec3(gl_FragCoord.x - 0.5 * u_size.x, 0.5 * u_size.y - gl_FragCoord.y, 1.0);
  vec2 p = vec2(dot(u_vx, q), dot(u_vy, q)) + 0.5 * u_size, px = 1.0 / u_size;
  float y = cubic(u_y, p, u_size, -0.5).r;
  float low = 0.25 * (textureLod(u_y, (p + vec2(-1.5, -0.5)) * px, 0.0).r + textureLod(u_y, (p + vec2(0.5, -1.5)) * px, 0.0).r
                    + textureLod(u_y, (p + vec2(1.5, 0.5)) * px, 0.0).r + textureLod(u_y, (p + vec2(-0.5, 1.5)) * px, 0.0).r);
  vec4 c = cubic(u_c, p * 0.5, u_size * 0.5, -0.5);
  // What is left of the noise here: less, the more frames were averaged. Detail counts as such once it rises above that.
  float k = clamp(low * 8.0 - 0.5, 0.0, 7.0);
  int i = int(k);
  float s = mix(u_noise[i].x, u_noise[min(i + 1, 7)].x, fract(k));
  float d = y - low, e = d * d / (d * d + s * s / max(32.0 * c.b, 1.0)), r = d / u_limit;
  float raw = max(low + d * (mix(u_rest, 1.0, e) + u_boost * e * e / (1.0 + r * r)), 0.0);
  // black point with a soft toe, light in the middle and the shadows, a soft shoulder instead of clipping
  float z = raw;
  if (u_tone.w > 0.5) {
    z = raw * raw * (1.0 + u_tone.x) / (raw + u_tone.x + 1e-5);
    float b = min(1.0, z * u_tone.y);
    float top = u_tone.y * (1.0 + u_tone.z * (1.0 - b) * (1.0 - b) * (1.0 - b));
    z *= top;
    if (z > 0.86 && top > 1.0) { float t = min((z - 0.86) / (top - 0.86), 1.0), s = (top - 0.86) / 0.14; z = 0.86 + 0.14 * t * s / (1.0 + (s - 1.0) * t); } // white stays white
  }
  vec2 h = (c.rg - 0.50196) * mix(1.0, z / max(raw, 1e-3), 0.85); // colour goes along, so the hue stays
  o = vec4(vec3(z + 1.5748 * h.y, z - 0.18733 * h.x - 0.46813 * h.y, z + 1.8556 * h.x) + dither(), 1.0);
}`,k=n=>n+1>>1,A=class{constructor(e,s,t,o={}){this.g=e,this.w=s,this.h=t,this.o={most:8,mostC:16,sharp:-.6,range:[2.5,4.5],edge:.0036,stay:2e-5,boost:.5,limit:.05,rest:.5,...o};let a={splitY:mt,splitC:pt,down:xt,search4:nt(5),search3:nt(2),refine:_t,drift:wt,diff:vt,stats:gt,pack:yt,trust:bt,count:Mt,blendY:zt,blendC:kt,show:Lt};this.p={};for(let c in a)this.p[c]=e.compile("video."+c,a[c]);this.fine=Math.max(1,Math.ceil(Math.log2(Math.max(s,t)/1920))+1),this.tile=8<<this.fine,this.gridW=Math.ceil(s/this.tile),this.gridH=Math.ceil(t/this.tile),this.old=null,this.n=0,this.sigma=null}pyramid(e){let{g:s,p:t}=this,o=[e];for(let a=1;a<=this.fine+3;a++){let c=s.texture(k(o[a-1].w),k(o[a-1].h),"r8");s.pass(t.down,c,{u_t:o[a-1]}),o.push(c)}return o}motion(e,s){let{g:t,p:o,w:a,h:c,fine:r}=this,u=null,p=d=>t.texture(Math.ceil(a/d),Math.ceil(c/d),"rgba16f");for(let[d,i,g]of[[r+3,4,"search4"],[r+2,4,"search3"]]){let x=1<<d,_=i*x,y=p(_);t.pass(o[g],y,{u_new:e[d],u_old:s[d],u_hint:u||rt(this),u_scale:x,u_stride:_,u_hintUv:u?[1/(u.w*u.s),1/(u.h*u.s)]:[0,0],u_known:u?1:0,u_stay:this.o.stay}),t.free(u),u=Object.assign(y,{s:_})}let l=p(this.tile),h=this.sigma?this.sigma[3][0]:.01;return t.pass(o.refine,l,{u_new:e[r],u_old:s[r],u_hint:u,u_scale:1<<r,u_stride:this.tile,u_hintUv:[1/(u.w*u.s),1/(u.h*u.s)],u_hintStep:[1/u.w,1/u.h],u_calm:.001+24*h*h,u_soft:9*h*h+4e-4}),t.free(u),l}push(e){let{g:s,p:t,w:o,h:a,o:c}=this,r=[o,a],u=s.upload(e,o,a),p=s.texture(o,a,"r8"),l=s.texture(k(o),k(a),"rgba8");s.pass(t.splitY,p,{u_src:u}),s.pass(t.splitC,l,{u_src:u,u_size:r});let h=this.old;if(this.n++,!h){let M=s.texture(k(o),k(a),"r8");return s.pass(t.count,M,{u_trust:at(this),u_count:at(this),u_flow:rt(this),u_size:r,u_flowUv:[0,0],u_most:1,u_first:1}),this.old={y:this.pyramid(p),c:l,count:M},{y:p,c:l,flow:null,stats:null}}let d=this.pyramid(p),i=this.motion(d,h.y),g={u_flow:i,u_size:r,u_flowUv:[1/(i.w*this.tile),1/(i.h*this.tile)]},x=s.texture(4,4,"rgba16f");s.pass(t.drift,x,{...g,u_new:d[1],u_old:h.y[1]});let _=s.texture(k(o),k(a),"rgba8");s.pass(t.diff,_,{...g,u_new:d[1],u_old:h.y[1],u_newC:l,u_oldC:h.c,u_drift:x});let y=s.texture(k(_.w),k(_.h),"rgba8");s.pass(t.down,y,{u_t:_});let w=s.texture(this.gridW,this.gridH,"rgba8",!0);s.pass(t.stats,w,{u_diff:_,u_wide:y,u_cell:this.tile/2});let f=s.texture(this.gridW,this.gridH,"rgba8",!0);s.pass(t.pack,f,{u_flow:i,u_unit:this.tile/16});let m=s.texture(k(o),k(a),"r8");s.pass(t.trust,m,{...g,u_diff:_,u_wide:y,u_sigma:(this.sigma||R).flat(),u_range:c.range,u_edge:c.edge});let b=s.texture(k(o),k(a),"r8");s.pass(t.count,b,{...g,u_trust:m,u_count:h.count,u_most:Math.max(c.most,c.mostC),u_first:0});let z=s.texture(o,a,"r8");s.pass(t.blendY,z,{...g,u_new:p,u_old:h.y[0],u_count:b,u_drift:x,u_most:c.most,u_sharp:c.sharp,u_seed:this.n%61});let v=s.texture(k(o),k(a),"rgba8");return s.pass(t.blendC,v,{...g,u_new:l,u_old:h.c,u_count:b,u_most:c.mostC,u_seed:(this.n+30)%61}),s.free(...d,l,i,x,_,y,m,...h.y.slice(1),h.count),this.old={y:this.pyramid(z),c:v,count:b},{y:z,c:v,flow:f,stats:w}}show(e,s,t=Ft){let{o,w:a,h:c}=this;this.g.pass(this.p.show,null,{u_y:e.y,u_c:e.c,u_size:[a,c],u_vx:[s.a,-s.b,s.x],u_vy:[s.b,s.a,s.y],u_noise:(this.sigma||R).flat(),u_boost:o.boost,u_limit:o.limit,u_rest:o.rest,u_tone:t,u_seed:this.n%61})}learn(e){let s=Nt(e),t=this.sigma;this.sigma=t?t.map((o,a)=>o.map((c,r)=>c+.15*(s[a][r]-c))):s}},Ft=[0,1,0,0],R=Array.from({length:8},()=>[.012,.008,.01,0]),rt=n=>n.zero=n.zero||n.g.texture(1,1,"rgba16f"),at=n=>n.none=n.none||n.g.texture(1,1,"r8");function Nt(n){let e=Array.from({length:8},()=>[[],[],[]]);for(let o=0;o<n.length;o+=4){let a=n[o+3];if(!(a<3||a>250))for(let c=0;c<3;c++)e[a*8>>8][c].push(n[o+c])}let s=[.0015,8e-4,.001],t=e.map(o=>o.map((a,c)=>{if(a.length<24)return NaN;a.sort((u,p)=>u-p);let r=a[Math.floor(a.length*.3)]/255;return Math.max(s[c],r*r/8*1.08)}));for(let o=0;o<3;o++){let a=t.map(r=>r[o]).filter(Number.isFinite).sort((r,u)=>r-u),c=Math.min(.027,Math.max(.012,2*(a[a.length>>1]||0)));for(let r of t)r[o]>c&&(r[o]=c)}for(let o=0;o<3;o++){let a=t.map((c,r)=>[r,c[o]]).filter(c=>Number.isFinite(c[1]));t.forEach((c,r)=>{Number.isFinite(c[o])||(c[o]=a.length?a.reduce((u,p)=>Math.abs(p[0]-r)<Math.abs(u[0]-r)?p:u)[1]:R[0][o])})}return t.forEach(o=>o[3]=0),t}function ut(n,e){let{gridW:s,gridH:t,tile:o,w:a,h:c}=e,r=s*t,u={n:r,x:new Float32Array(r),y:new Float32Array(r),dx:new Float32Array(r),dy:new Float32Array(r),w:new Float32Array(r)},p=o/16/16;for(let l=0,h=0;l<t;l++)for(let d=0;d<s;d++,h++){let i=h*4;u.x[h]=(d+.5)*o-a/2,u.y[h]=(l+.5)*o-c/2,u.dx[h]=(n[i]+256*(n[i+2]>>4)-2048)*p,u.dy[h]=(n[i+1]+256*(n[i+2]&15)-2048)*p,u.w[h]=l&&d&&(l+1)*o<c&&(d+1)*o<a?n[i+3]/255:0}return u}var N={a:1,b:0,x:0,y:0},G=(n,e)=>({a:n.a*e.a-n.b*e.b,b:n.b*e.a+n.a*e.b,x:n.a*e.x-n.b*e.y+n.x,y:n.b*e.x+n.a*e.y+n.y});function Ct(n){let e=n.a*n.a+n.b*n.b,s=n.a/e,t=-n.b/e;return{a:s,b:t,x:-(s*n.x-t*n.y),y:-(t*n.x+s*n.y)}}function dt(n,e=[N],s=.6){let t=0;for(let a=0;a<n.n;a++)t+=n.w[a];if(!(t>0))return{m:N,share:0,spread:0};let o=null;for(let a of[St(n),...e]){let c=a,r=0;for(let u of[8,4,2,1,1,1]){let p=(s*u)**2,l=Et(n,c,p);if(!l)break;c=l.m,r=l.sum}(!o||r>o.sum*1.05)&&(o={m:c,sum:r})}return{m:o.m,share:o.sum/t}}function Et(n,e,s){let t=0,o=0,a=0,c=0,r=0,u=0,p=0,l=0,h=0;for(let f=0;f<n.n;f++){if(!n.w[f])continue;let m=n.x[f],b=n.y[f],z=m+n.dx[f],v=b+n.dy[f],M=e.a*m-e.b*b+e.x-z,L=e.b*m+e.a*b+e.y-v,C=s/(s+M*M+L*L),F=n.w[f]*C*C;h+=F,t+=F,o+=F*m,a+=F*b,c+=F*z,r+=F*v,u+=F*(m*m+b*b),p+=F*(m*z+b*v),l+=F*(m*v-b*z)}if(!(t>1e-6))return null;let d=o/t,i=a/t,g=c/t,x=r/t,_=u/t-d*d-i*i;if(!(_>1))return{m:{a:1,b:0,x:g-d,y:x-i},sum:h};let y=(p/t-d*g-i*x)/_,w=(l/t-d*x+i*g)/_;return{m:{a:y,b:w,x:g-y*d+w*i,y:x-w*d-y*i},sum:h}}function St(n){let e=[],s=[];for(let t=0;t<n.n;t++)n.w[t]&&(e.push(n.dx[t]),s.push(n.dy[t]));return e.sort((t,o)=>t-o),s.sort((t,o)=>t-o),{a:1,b:0,x:e[e.length>>1],y:s[s.length>>1]}}function Tt(n,e,s,t,o=1,{speed:a=.01,pull:c=3e-5}={}){let r=n.length,u=new Float64Array(r).fill(c),p=new Float64Array(r),l=new Float64Array(r),h=new Float64Array(r);for(let x=0;x<r;x++)h[x]=c*n[x];let d=(x,_,y)=>{if(!(x-_.length+1<0&&!t)){for(let w=0;w<_.length;w++)if(!(x-w<0))for(let f=0;f<_.length;f++){let m=y*_[w]*_[f];x-f<0?h[x-w]-=m*t[f-x-1]:w===f?u[x-w]+=m:f===w+1?p[x-w]+=m:f===w+2&&(l[x-w]+=m)}}};for(let x=0;x<r;x++){let _=s[x],y=x?s[x-1]:o;d(x,[1/_,-1/_],a),d(x,[2/(_*(_+y)),-2/(_*y),2/(y*(_+y))],1)}let i=new Int8Array(r),g=null;for(let x=0;x<40;x++){g=At(u,p,l,h,i,n,e);let _=0,y=-1,w=0,f=!1;for(let m=0;m<r;m++){let b=0,z=0;i[m]?(z=-i[m]*(h[m]-(u[m]*g[m]+(m?p[m]*g[m-1]:0)+(m>1?l[m]*g[m-2]:0)+(m+1<r?p[m+1]*g[m+1]:0)+(m+2<r?l[m+2]*g[m+2]:0))),b=z>1e-12?0:i[m]):(z=Math.abs(g[m]-n[m])-e[m],b=z>1e-9?Math.sign(g[m]-n[m]):0),b!==i[m]&&(x<6?(i[m]=b,f=!0):z>_&&(_=z,y=m,w=b))}if(y>=0&&(i[y]=w,f=!0),!f)break}return g.map((x,_)=>Math.min(n[_]+e[_],Math.max(n[_]-e[_],x)))}function At(n,e,s,t,o,a,c){let r=n.length,u=new Float64Array(r),p=new Float64Array(r),l=new Float64Array(r),h=new Float64Array(r),d=i=>a[i]+o[i]*c[i];for(let i=0;i<r;i++){let g=t[i],x=i?e[i]:0,_=i>1?s[i]:0,y=n[i];o[i]?(g=d(i),y=1,x=_=0):(x&&o[i-1]&&(g-=x*d(i-1),x=0),_&&o[i-2]&&(g-=_*d(i-2),_=0),i+1<r&&o[i+1]&&(g-=e[i+1]*d(i+1)),i+2<r&&o[i+2]&&(g-=s[i+2]*d(i+2))),l[i]=i>1?_/u[i-2]:0,p[i]=i?(x-(i>1?l[i]*u[i-2]*p[i-1]:0))/u[i-1]:0,u[i]=y-(i?p[i]*p[i]*u[i-1]:0)-(i>1?l[i]*l[i]*u[i-2]:0),h[i]=g-(i?p[i]*h[i-1]:0)-(i>1?l[i]*h[i-2]:0)}for(let i=0;i<r;i++)h[i]/=u[i];for(let i=r-1;i>=0;i--)h[i]-=(i+1<r?p[i+1]*h[i+1]:0)+(i+2<r?l[i+2]*h[i+2]:0);return h}var It=1.05,ht=({zoom:n,speed:e},s,t)=>{let o=Math.min(.0012,Math.max(-1e-4,(s-n)/15)),a=e+Math.min(5e-5*t,Math.max(-5e-5*t,o-e));return{zoom:n+a*t,speed:a}},I=class{constructor(e,s,{look:t=15,crop:o=.1,turn:a=.02,base:c=It}={}){Object.assign(this,{w:e,h:s,look:t,turn:a,base:c,most:1/(1-o)}),this.m=[],this.step=[],this.far=[],this.done=0,this.ended=!1,this.crop=null,this.past=null}add(e,s=1){let t=Math.max(Math.abs((e.a-1)*this.w)+Math.abs(e.b*this.h)+2*Math.abs(e.x),Math.abs((e.a-1)*this.h)+Math.abs(e.b*this.w)+2*Math.abs(e.y))/2;this.far.push(t),this.far.length>9&&this.far.shift();let o=this.far.slice().sort((c,r)=>c-r)[this.far.length>>1],a=.1*Math.max(1,this.h/1080);this.m.push(this.m.length&&(t>5*a||t>a&&o>a)?e:N),this.step.push(Math.min(6,Math.max(.3,s)))}next(){let e=this.done,s=Math.min(this.look+1,this.m.length-e);if(s<1||s<=this.look&&!this.ended)return null;this.done++;let{w:t,h:o}=this,a=e?Ct(this.m[e]):N,c=this.past&&this.past.map(v=>lt(G(a,v))),r=[];for(let v=0,M=N;v<s;v++)r.push(lt(M=v?G(M,this.m[e+v]):M));let u=this.step.slice(e,e+s),p=(v,M)=>Tt(r.map(L=>L[v]),M,u,c&&c.map(L=>L[v]),e?this.step[e-1]:1),l=this.crop,h=r.map((v,M)=>l?Math.min(this.most,(l=ht(l,this.most+.02,u[M])).zoom):this.most),d=Math.min(t,o)/Math.max(t,o),i=p("turn",h.map(v=>Math.min(this.turn,.8*(v-1)*d))),g=p("size",h.map(v=>Math.min(.015,.2*(v-1)))),x=r.map((v,M)=>{let L=Math.cos(i[M]-v.turn),C=Math.abs(Math.sin(i[M]-v.turn)),F=Math.exp(g[M]-v.size)/2;return{x:F*(L*t+C*o),y:F*(C*t+L*o)}}),_=(v,M,L,C)=>Math.max(0,C/2-x[v][L]/M),y=p("x",r.map((v,M)=>_(M,h[M],"x",t)*Math.exp(v.size))),w=p("y",r.map((v,M)=>_(M,h[M],"y",o)*Math.exp(v.size))),f=1;r.forEach((v,M)=>{let L=Math.exp(-v.size);f=Math.max(f,x[M].x/(t/2-Math.abs(y[M]-v.x)*L),x[M].y/(o/2-Math.abs(w[M]-v.y)*L))}),f>1.0002&&(f=Math.max(this.base,1+(f-1)*1.25,this.guess(e,s))),this.crop=this.crop?ht(this.crop,Math.min(this.most,f),u[0]):{zoom:f,speed:0},f=this.crop.zoom=Math.min(this.most,Math.max(1,this.crop.zoom));let m=(v,M)=>Math.min(M,Math.max(-M,v)),b=ft({turn:i[0],size:g[0],x:m(y[0],_(0,f,"x",t)),y:m(w[0],_(0,f,"y",o))}),z=this.past?G(a,this.past[0]):ft({turn:2*i[0]-(i[1]||0),size:2*g[0]-(g[1]||0),x:2*y[0]-(y[1]||0),y:2*w[0]-(w[1]||0)});return this.past=[b,z],f<1.0002?{...N,zoom:1}:{a:b.a/f,b:b.b/f,x:b.x,y:b.y,zoom:f}}guess(e,s){let t=Math.max(1,e),o=e+s-t>>1;return o<3?1:Math.min(this.unrest(t,o),this.unrest(t+o,o))}unrest(e,s){let t=1;for(let[o,a]of[[this.w,c=>c.x],[this.h,c=>c.y],[this.h,c=>c.b*this.w/2]]){let c=0,r=0;for(let p=e;p<e+s;p++){let l=a(this.m[p])/this.step[p];c+=l,r+=l*l}let u=34*Math.sqrt(Math.max(0,r/s-(c/s)**2));t+=1/Math.max(.5,1-u/o)-1}return t}},lt=n=>({turn:Math.atan2(n.b,n.a),size:Math.log(n.a*n.a+n.b*n.b)/2,x:n.x,y:n.y}),ft=n=>({a:Math.exp(n.size)*Math.cos(n.turn),b:Math.exp(n.size)*Math.sin(n.turn),x:n.x,y:n.y});function Dt(n){let e=new Float32Array(n.length/4);for(let h=0;h<e.length;h++)e[h]=n[h*4+3]/255;e.sort();let s=e.length,t=Math.min(.03,Math.max(0,e[Math.floor(.004*s)]-.02)),o=h=>h*h*(1+t)/(h+t+1e-5),a=h=>o(e[Math.min(s-1,Math.floor(h*s))]),c=0;for(let h=0;h<s;h++)c+=o(e[h])/s;let r=.5*(c+a(.5)),u=.92/Math.max(a(.99),.05),p=Math.max(1,Math.min(1.35,1+(Math.min(u,.4/Math.max(r,.01))-1)*.8)),l=Math.max(0,1-a(.1)*p/.3);return[t,Math.log2(p),.32*(.35+.65*l)]}var D=class{constructor(e){this.look=e,this.list=[],this.now=null}add(e){this.list.push(e?Dt(e):null)}at(e,s=1/30){let t=[0,0,0],o=0;for(let u=e;u<=e+this.look&&u<this.list.length;u++)this.list[u]&&(this.list[u].forEach((p,l)=>t[l]+=p),o++);if(o){let u=t.map(l=>l/o),p=this.now?1-Math.exp(-s/.8):1;this.now=this.now?this.now.map((l,h)=>l+p*(u[h]-l)):u}let[a,c,r]=this.now||[0,0,0];return[a,2**c,r,1]}};var E=()=>performance.now(),q=9e4,qt=2,Bt=10,Ot=1e8,Rt=3e3,Ut=4e4,Wt=3840*2160,Gt=600*30*1920*1080,ee=()=>typeof VideoDecoder=="function"&&typeof VideoEncoder=="function"&&typeof VideoFrame=="function"&&typeof WebGL2RenderingContext=="function",S=n=>Object.assign(new Error(n),{code:"refused"}),Pt=()=>new DOMException("stopped","AbortError");async function $t(n,{space:e=1/0}={}){let s=await B(n).catch(()=>null),t=s&&s.video;if(!t||!t.n||!t.width)throw S("This kind of video cannot be enhanced.");let o=t.colr&&t.colr.length>15&&t.colr[8]===110?t.colr[14]*256+t.colr[15]:1;if(/^h[ev][vc]1\.[A-C]?2\./.test(t.codec)||o===16||o===18)throw S("HDR videos cannot be enhanced.");let a=t.width&-2,c=t.height&-2,r=st(t),u=r.time.size;if(u<5)throw S("This video is too short to enhance.");if(a*c>Wt)throw S("This video is too large to enhance (4K is the limit).");let p=Gt/(a*c);if(u>p)throw S("This video is too long to enhance. The limit at this size is "+Math.floor(p*r.step/60)+" minutes.");let l=await VideoDecoder.isConfigSupported({codec:t.codec,codedWidth:t.width,codedHeight:t.height,description:t.description}).catch(()=>null);if(!l||!l.supported)throw S("This phone cannot open the picture track of this video.");let h=Math.min(120,1/r.step),d=0;for(let x of t.size)d+=x;let i=r.at[r.at.length-1]+r.step,g=Math.round(Math.min(4e7,Math.max(3e6,a*c*Math.max(24,h)*.2,d*8/i*(t.codec.startsWith("avc")?1:1.5))));if(g*i/8+n.size>e*.9)throw S("Not enough free storage to enhance this video.");return{movie:s,v:t,plan:r,w:a,h:c,fps:h,frames:u,bitrate:g,seconds:i}}async function se(n,e={}){let s=new P(n,await $t(n,e),e);try{return await Y(t=>(s.alive=t,s.run()),Ut,"Enhancing")}finally{s.over=!0,s.close()}}var P=class{constructor(e,s,t){Object.assign(this,s,{blob:e,opt:t}),this.ranks=[...this.plan.time.keys()],this.order=new Map(this.ranks.map((a,c)=>[a,c])),this.at=this.plan.at;let o=Math.max(6,Math.min(Math.round(this.fps/2),24,Math.floor(Ot/(this.w*this.h*2))));this.path=new I(this.w,this.h,{look:o}),this.tone=new D(o),this.motion=N,this.views=[],this.tones=[],this.drawn=new Set,this.stats={read:0,waitDecode:0,waitEncode:0,lost:0,decoderErrors:0,encoderErrors:0,graphicsErrors:0,stalls:0,rests:0,frames:this.frames,look:o,crop:0},this.breath=E()}async run(){let{w:e,h:s,fps:t,stats:o,opt:a}=this,c=E(),r=a.config||await J(e,s,t,a.bitrate||this.bitrate);this.enc=new O(r,o,a);for(let p=0,l=0,h=0;;)try{await this.pass(l);break}catch(d){if(d.name==="AbortError")throw d;let{enc:i}=this,g=this.g&&this.g.lost;if(d.code==="encoder-stall"&&!i.chunks.length&&o.stalls<2){Z(!1),r=await X(e,s,t,r.bitrate,o.stalls++?"realtime":"quality",!0),i.close(),this.enc=new O(r,o,a),l=0;continue}if(d.code==="rest")o.rests++,i.close();else{if(i.chunks.length>h+60&&(p=0),h=i.chunks.length,++p>4||!(g||i.error||d.code==="encoder-stall"||/graphics/.test(d.message)))throw d;i.error||d.code==="encoder-stall"?o.encoderErrors++:o.graphicsErrors++}this.dropGraphics(),await this.awake();let x=i.chunks.length?i.chunks[i.chunks.length-1].ts+500:-1;if(l=this.at.findIndex(_=>_*1e6>x),l<0)break;i.restart()}let u=await this.pack(r);return o.total=E()-c,{blob:u,first:this.first,stats:o}}async pass(e){let{blob:s,v:t,plan:o,opt:a,stats:c,path:r,enc:u}=this;this.openGraphics();let{g:p,filter:l,out:h}=this;await p.ready();let d=[],i=[],g=-1e9,x=async y=>{for(;i.length>y;){let w=i.shift(),[f,m]=await w;l.learn(m),this.sigma=l.sigma,this.measured(dt(ut(f,l),[N,this.motion]).m,m)}},_=async y=>{for(;d.length>y;){let{i:w,y:f,c:m}=d[0];for(let b;(b=this.views.length)<=w;){let z=r.next();if(!z)return;this.views.push(a.steady===!1?{...N,zoom:1}:z),this.tones.push(a.tone===!1?void 0:this.tone.at(b,this.gap(b)))}if(d.shift(),w>=e){l.show({y:f,c:m},this.views[w],this.tones[w]),h.grab(),this.first||(this.first=this.thumb(h.canvas)),this.drawn.add(w);let b=w===e||this.at[w]-g>=qt;b&&(g=this.at[w],u.spill(),u.steer()),u.encode(h.canvas,Math.round(this.at[w]*1e6),Math.round(o.step*1e6),b),c.crop=Math.max(c.crop,1-1/this.views[w].zoom),await u.room(),a.onProgress&&a.onProgress((w+1)/this.frames)}p.free(f,m)}};for await(let{rank:y,frame:w}of K(s,t,o,c,{...a,from:this.ranks[Math.max(0,e-Bt)],again:()=>this.again()})){let f=this.order.get(y);if(f===void 0){w.close();continue}let m;try{if(await this.turn(),p.lost)throw new Error("graphics context lost");m=l.push(w)}finally{w.close()}if(d.push({i:f,y:m.y,c:m.c}),r.m.length+i.length<f)for(await x(0);r.m.length<f;)this.measured(N,null);if(f>=r.m.length+i.length)if(m.flow){let b=Promise.all([p.read(m.flow),p.read(m.stats)]);b.catch(()=>{}),i.push(b)}else this.measured(N,null);p.free(m.flow,m.stats),await x(f<6?0:3),await _(1)}await x(0),r.ended=!0,await _(0),await u.finish()}measured(e,s){this.motion=e,this.path.add(e,this.gap(this.path.m.length)*30),this.tone.add(s)}gap(e){return e?this.at[e]-this.at[e-1]:this.plan.step}async turn(){this.check();let{hold:e}=this.opt,s=E();for(let t;t=e&&e();this.check()){if(document.hidden||E()-s>Rt)throw Object.assign(new Error("resting"),{code:"rest"});await t}E()-this.breath>12&&(await new Promise(t=>setTimeout(t,0)),this.breath=E(),this.check())}check(){if(this.over||this.opt.signal&&this.opt.signal.aborted)throw Pt();this.alive()}async again(){await new Promise(e=>setTimeout(e,300)),await this.turn()}async awake(){let{hold:e}=this.opt;do this.check(),await new Promise(s=>setTimeout(s,300));while(document.hidden||e&&e())}openGraphics(){this.g&&!this.g.lost&&this.dropGraphics();let e=Object.assign(document.createElement("canvas"),{width:this.w,height:this.h});this.g=new it(e),this.filter=new A(this.g,this.w,this.h,this.opt.filter),this.filter.sigma=this.sigma||null,this.out=V({canvas:e,gl:this.g.gl},this.w,this.h,this.opt.force2d)}dropGraphics(){if(!this.g)return;this.stats.memory=Math.max(this.stats.memory||0,this.g.peak);let e=this.g.gl.getExtension("WEBGL_lose_context");e&&e.loseContext(),this.g.canvas.width=this.g.canvas.height=1,this.out&&(this.out.canvas.width=this.out.canvas.height=1),this.g=this.out=this.filter=null}close(){this.dropGraphics(),this.enc&&this.enc.close()}thumb(e){let s=this.v.matrix?new DataView(this.v.matrix.buffer,this.v.matrix.byteOffset):null,[t,o,a,c]=s?[0,4,12,16].map(d=>Math.sign(s.getInt32(d))):[1,0,0,1],r=Math.min(1,720/Math.max(this.w,this.h)),u=Math.round(this.w*r),p=Math.round(this.h*r),l=Object.assign(document.createElement("canvas"),o?{width:p,height:u}:{width:u,height:p}),h=l.getContext("2d",{alpha:!1});return h.setTransform(t,o,a,c,t+a<0?l.width:0,o+c<0?l.height:0),h.drawImage(e,0,0,u,p),h.getImageData(0,0,1,1),l}async pack(e){let{enc:s,blob:t,movie:o,v:a,w:c,h:r,plan:u,opt:p}=this;s.spill();let l=s.chunks.map(f=>Math.round(f.ts*q/1e6));for(let f=1;f<l.length;f++)if(l[f]<=l[f-1])throw new Error("encoder output is reordered");if(this.drawn.size<this.frames*.9-1)throw new Error("too many pictures cannot be read");if(l.length<this.drawn.size*.98-1)throw new Error("the encoder left out pictures");l[0]=0;let h={type:"video",timescale:q,width:c,height:r,matrix:a.matrix,language:a.language,entry:$({codec:e.codec,width:c,height:r,description:Q(s.config.description),colr:tt(s.config)}),size:s.chunks.map(f=>f.size),key:s.chunks.map(f=>f.key),dur:l.map((f,m)=>m+1<l.length?l[m+1]-f:Math.round(u.step*q)),off:[]},d=o.audio,i=d&&{...H(t,d,et(p)),off:[]},g=[],x=0,_=0;for(let f=0;f<s.chunks.length;){let m=s.chunks[f].blob;for(;f<s.chunks.length&&s.chunks[f].blob===m;f++)h.off.push(x+s.chunks[f].off);if(g.push(m),x+=m.size,!i)continue;let b=f<s.chunks.length?l[f]/q*d.timescale+d.dts[0]:1/0,z=[];for(;_<d.n&&d.dts[_]<b;){let v=_+1;for(;v<d.n&&d.dts[v]<b&&d.off[v]===d.off[v-1]+d.size[v-1];)v++;let M=d.off[v-1]+d.size[v-1];for(z.push(new Uint8Array(await t.slice(d.off[_],M).arrayBuffer()));_<v;_++)i.off.push(x),x+=d.size[_]}z.length&&g.push(new Blob(z))}let y=j(i?[h,i]:[h],new Blob(g),{created:p.created||o.created||0}),w=await B(y);if(!w.video||w.video.n!==h.size.length||i&&(!w.audio||w.audio.n!==d.n))throw new Error("the new file is not complete");if(!await ot(y))throw new Error("the player does not accept the new file");return y}};export{se as enhance,ee as enhanceSupported,$t as examine};

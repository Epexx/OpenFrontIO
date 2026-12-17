/**
 * FxBlastPass — explosions drawn by a shader: a flash, a fireball that boils
 * and cools, sparks and drifting smoke, sharp at every zoom level.
 *
 * Holds what is exploding; blastFor() in FxSettings says how each unit does.
 */

import { DynamicInstanceBuffer } from "../../DynamicBuffer";
import { createProgram } from "../../utils/GlUtils";
import type { Blast } from "./FxSettings";

import blastFragSrc from "../../shaders/fx/blast.frag.glsl?raw";
import blastVertSrc from "../../shaders/fx/blast.vert.glsl?raw";

const FLOATS = 6; // x, y, radius, progress, seed, smoke

/**
 * Most blasts drawn at once. A MIRV lands hundreds of warheads within a
 * second; past this the oldest, already fading, give way to new ones.
 */
const MAX_BLASTS = 160;

interface ActiveBlast extends Blast {
  x: number;
  y: number;
  startMs: number;
  seed: number;
}

export class FxBlastPass {
  private program: WebGLProgram;
  private uCamera: WebGLUniformLocation;
  private vao: WebGLVertexArrayObject;
  private quadBuf: WebGLBuffer;
  private instanceBuf: DynamicInstanceBuffer;
  private active: ActiveBlast[] = [];
  private count = 0;
  private timeFn: () => number = () => performance.now();

  constructor(private gl: WebGL2RenderingContext) {
    this.program = createProgram(gl, blastVertSrc, blastFragSrc, "FxBlastPass");
    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;

    const glBuf = gl.createBuffer()!;
    this.instanceBuf = new DynamicInstanceBuffer(gl, glBuf, 32, FLOATS);

    this.vao = gl.createVertexArray()!;
    gl.bindVertexArray(this.vao);
    this.quadBuf = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 1, 0, 1, 1, 0, 1]),
      gl.STATIC_DRAW,
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    const stride = FLOATS * 4;
    gl.bindBuffer(gl.ARRAY_BUFFER, glBuf);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 16);
    gl.vertexAttribDivisor(2, 1);
    gl.bindVertexArray(null);
  }

  /** @param ref - the tile it is on; gives each blast a shape of its own */
  push(x: number, y: number, ref: number, blast: Blast, startMs: number): void {
    if (this.timeFn() - startMs >= blast.durationMs) return;
    if (this.active.length >= MAX_BLASTS) this.active.shift();
    this.active.push({
      ...blast,
      x,
      y,
      startMs,
      seed: ((ref * 0.618034) % 1) + 0.01,
    });
  }

  tick(): void {
    if (this.active.length === 0) {
      this.count = 0;
      return;
    }
    const now = this.timeFn();
    this.active = this.active.filter((b) => now - b.startMs < b.durationMs);
    this.count = this.active.length;
    this.instanceBuf.ensureCapacity(this.count);
    const data = this.instanceBuf.float32;
    let o = 0;
    for (const b of this.active) {
      data[o++] = b.x;
      data[o++] = b.y;
      data[o++] = b.radius;
      data[o++] = Math.max(0, (now - b.startMs) / b.durationMs);
      data[o++] = b.seed;
      data[o++] = b.smoke;
    }
  }

  draw(cameraMatrix: Float32Array): void {
    if (this.count === 0) return;
    const gl = this.gl;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.instanceBuf.buffer);
    gl.bufferSubData(
      gl.ARRAY_BUFFER,
      0,
      this.instanceBuf.float32,
      0,
      this.count * FLOATS,
    );
    gl.bindVertexArray(this.vao);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, this.count);
  }

  setTimeFn(fn: () => number): void {
    this.timeFn = fn;
  }

  clear(): void {
    this.active = [];
    this.count = 0;
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    this.instanceBuf.dispose();
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.quadBuf);
  }
}

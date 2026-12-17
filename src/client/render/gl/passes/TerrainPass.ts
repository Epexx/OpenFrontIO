/**
 * TerrainPass — renders the terrain map as a textured quad.
 *
 * Initial upload happens once; incremental updates flow through
 * applyTerrainRects() so water-nuke conversions (land → water) are reflected
 * live. Vertex shader transforms the map quad by the camera mat3.
 *
 * Plain, the fragment shader samples the RGBA8 terrain texture with
 * nearest-neighbour filtering, one flat color per tile. Detailed, it blends
 * colors between tiles, lights the land from a relief texture (see
 * TerrainRelief) and animates the water; coasts stay tile-crisp, since what
 * is land decides where players can go.
 */

import type { TerrainRect } from "../../types";
import terrainFragSrc from "../shaders/terrain/terrain.frag.glsl?raw";
import terrainVertSrc from "../shaders/terrain/terrain.vert.glsl?raw";
import {
  buildTerrainRGBA,
  encodeTerrainTile,
  TerrainColorOverrides,
} from "../utils/ColorUtils";
import {
  createMapQuad,
  createProgram,
  createTexture2D,
  shaderSrc,
} from "../utils/GlUtils";
import { buildRelief } from "../utils/TerrainRelief";

// ---------------------------------------------------------------------------
// TerrainPass
// ---------------------------------------------------------------------------

export class TerrainPass {
  private program: WebGLProgram;
  private tex: WebGLTexture;
  private vao: WebGLVertexArrayObject;
  private uCamera: WebGLUniformLocation;
  private uDetail: WebGLUniformLocation;
  private uTime: WebGLUniformLocation;
  private uPxPerTile: WebGLUniformLocation;
  /** Samples the color texture smoothly, next to its own crisp filtering. */
  private smoothSampler: WebGLSampler;
  /** Made the first time the terrain is drawn detailed. */
  private reliefTex: WebGLTexture | null = null;
  private readonly startTime = performance.now();
  private mapW: number;
  private mapH: number;
  // Base ocean (deep water) color; reused by applyTerrainRects and rebuilds.
  private terrainColors: TerrainColorOverrides | undefined;
  // Scratch RGBA buffer for rect sub-uploads; grown as needed and reused
  // across applyTerrainRects calls.
  private rgbaScratch = new Uint8Array(0);

  constructor(
    private gl: WebGL2RenderingContext,
    // Regenerates current per-tile terrain bytes (reflecting water-nuke
    // conversions) for the rare full re-bake in setTerrainColors. A provider
    // instead of a retained buffer: terrain bytes are map-sized (8 MB on the
    // giant map).
    private terrainSource: () => Uint8Array,
    terrainBytes: Uint8Array,
    mapW: number,
    mapH: number,
    terrainColors?: TerrainColorOverrides,
  ) {
    this.mapW = mapW;
    this.mapH = mapH;
    this.terrainColors = terrainColors;
    this.program = createProgram(
      gl,
      shaderSrc(terrainVertSrc, { MAP_W: mapW, MAP_H: mapH }),
      shaderSrc(terrainFragSrc, { MAP_W: mapW, MAP_H: mapH }),
      "TerrainPass",
    );
    this.uCamera = gl.getUniformLocation(this.program, "uCamera")!;
    this.uDetail = gl.getUniformLocation(this.program, "uDetail")!;
    this.uTime = gl.getUniformLocation(this.program, "uTime")!;
    this.uPxPerTile = gl.getUniformLocation(this.program, "uPxPerTile")!;
    gl.useProgram(this.program);
    gl.uniform1i(gl.getUniformLocation(this.program, "uTerrain"), 0);
    gl.uniform1i(gl.getUniformLocation(this.program, "uTerrainSmooth"), 1);
    gl.uniform1i(gl.getUniformLocation(this.program, "uRelief"), 2);

    this.smoothSampler = gl.createSampler()!;
    gl.samplerParameteri(
      this.smoothSampler,
      gl.TEXTURE_MIN_FILTER,
      gl.LINEAR_MIPMAP_LINEAR,
    );
    gl.samplerParameteri(this.smoothSampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    for (const wrap of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) {
      gl.samplerParameteri(this.smoothSampler, wrap, gl.CLAMP_TO_EDGE);
    }

    this.tex = createTexture2D(gl, {
      width: mapW,
      height: mapH,
      internalFormat: gl.RGBA8,
      format: gl.RGBA,
      type: gl.UNSIGNED_BYTE,
      data: this.bake(terrainBytes),
      filter: gl.NEAREST, // pixel-crisp at all zoom levels
    });
    gl.generateMipmap(gl.TEXTURE_2D);

    this.vao = createMapQuad(gl, mapW, mapH);
  }

  /**
   * Replace the base terrain colors and re-upload the whole terrain texture.
   * Called when the user changes the terrain colors in graphics settings.
   */
  setTerrainColors(terrainColors?: TerrainColorOverrides): void {
    this.terrainColors = terrainColors;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage2D(
      gl.TEXTURE_2D,
      0,
      0,
      0,
      this.mapW,
      this.mapH,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      this.bake(this.terrainSource()),
    );
    gl.generateMipmap(gl.TEXTURE_2D);
  }

  /** Colors, with the raw terrain byte in the alpha the terrain doesn't need. */
  private bake(terrainBytes: Uint8Array): Uint8Array {
    const rgba = buildTerrainRGBA(
      terrainBytes,
      this.mapW,
      this.mapH,
      this.terrainColors,
    );
    for (let i = 0; i < terrainBytes.length; i++) {
      rgba[i * 4 + 3] = terrainBytes[i];
    }
    return rgba;
  }

  /** The relief texture, for passes that light what they draw on the land. */
  relief(): WebGLTexture {
    this.reliefTex ??= createTexture2D(this.gl, {
      width: this.mapW,
      height: this.mapH,
      internalFormat: this.gl.RG8,
      format: this.gl.RG,
      type: this.gl.UNSIGNED_BYTE,
      data: buildRelief(this.terrainSource(), this.mapW, this.mapH),
      filter: this.gl.LINEAR,
    });
    return this.reliefTex;
  }

  /**
   * Update terrain regions in-place (e.g. land→water from a water nuke).
   * Each rect's terrain bytes are stored row-major, concatenated in `bytes`
   * in rect order. One texSubImage2D per rect — a massive bomb changes tens
   * of thousands of tiles, so per-tile 1×1 uploads are too slow. A later full
   * re-upload (setTerrainColors) regenerates from terrainSource, whose
   * backing game map already reflects these conversions.
   */
  applyTerrainRects(rects: readonly TerrainRect[], bytes: Uint8Array): void {
    if (rects.length === 0) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    let offset = 0;
    for (const r of rects) {
      const count = r.w * r.h;
      if (this.rgbaScratch.length < count * 4) {
        this.rgbaScratch = new Uint8Array(count * 4);
      }
      for (let i = 0; i < count; i++) {
        encodeTerrainTile(
          bytes[offset + i],
          this.rgbaScratch,
          i * 4,
          this.terrainColors,
        );
        this.rgbaScratch[i * 4 + 3] = bytes[offset + i];
      }
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        r.x,
        r.y,
        r.w,
        r.h,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        this.rgbaScratch,
        0,
      );
      offset += count;
    }
    gl.generateMipmap(gl.TEXTURE_2D);
    this.updateRelief(rects, bytes);
  }

  /** Relights changed regions, each on its own: their edges are the sea's. */
  private updateRelief(rects: readonly TerrainRect[], bytes: Uint8Array): void {
    if (this.reliefTex === null) return;
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.reliefTex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    let offset = 0;
    for (const r of rects) {
      const count = r.w * r.h;
      const relief = buildRelief(
        bytes.subarray(offset, offset + count),
        r.w,
        r.h,
      );
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        r.x,
        r.y,
        r.w,
        r.h,
        gl.RG,
        gl.UNSIGNED_BYTE,
        relief,
        0,
      );
      offset += count;
    }
  }

  /** Render the terrain. Call with depth test disabled, no blending. */
  draw(cameraMatrix: Float32Array, detailed = false): void {
    const gl = this.gl;
    const relief = detailed ? this.relief() : null;
    gl.useProgram(this.program);
    gl.uniformMatrix3fv(this.uCamera, false, cameraMatrix);
    gl.uniform1i(this.uDetail, detailed ? 1 : 0);
    // Wrapped, so the float keeps its precision over a long game.
    gl.uniform1f(
      this.uTime,
      ((performance.now() - this.startTime) / 1000) % 3600,
    );
    gl.uniform1f(
      this.uPxPerTile,
      (cameraMatrix[0] * gl.drawingBufferWidth) / 2,
    );

    if (relief !== null) {
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, relief);
    }
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    gl.bindSampler(1, this.smoothSampler);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);

    gl.bindVertexArray(this.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindSampler(1, null);
  }

  dispose(): void {
    const gl = this.gl;
    gl.deleteProgram(this.program);
    gl.deleteTexture(this.tex);
    if (this.reliefTex !== null) gl.deleteTexture(this.reliefTex);
    gl.deleteSampler(this.smoothSampler);
    // VAO + buffer leak is acceptable on dispose (context is being destroyed)
  }
}

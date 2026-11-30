// Reads the container (MOV/MP4) and returns every video sample with the
// timestamp stored in the file. No decoding here.
import MP4Box from 'mp4box';
import { buildFrames, type Frame, type RawSample } from './timing';

export interface VideoTrack {
  codec: string;
  codedWidth: number;
  codedHeight: number;
  timescale: number;
  /** display rotation in degrees from the track matrix (0, 90, 180, 270) */
  rotation: number;
  /** avcC / hvcC payload for VideoDecoder.configure */
  description?: Uint8Array;
  /** decode order */
  samples: RawSample[];
  /** presentation order */
  frames: Frame[];
}

function descriptionOf(trak: any): Uint8Array | undefined {
  const entry = trak?.mdia?.minf?.stbl?.stsd?.entries?.[0];
  const box = entry?.avcC ?? entry?.hvcC ?? entry?.vpcC ?? entry?.av1C;
  if (!box) return undefined;
  const stream = new MP4Box.DataStream(undefined, 0, MP4Box.DataStream.BIG_ENDIAN);
  box.write(stream);
  return new Uint8Array(stream.buffer, 8); // drop box header (size + type)
}

function rotationOf(matrix: ArrayLike<number> | undefined): number {
  if (!matrix || matrix.length < 5) return 0;
  // matrix is [a b u c d v x y w] in 16.16 fixed point; only sign/zero matters.
  const a = matrix[0], b = matrix[1];
  const deg = Math.round((Math.atan2(b, a) * 180) / Math.PI);
  return ((deg % 360) + 360) % 360;
}

export function demux(buffer: ArrayBuffer): Promise<VideoTrack> {
  return new Promise((resolve, reject) => {
    const file = MP4Box.createFile();
    file.onError = (e: unknown) => reject(new Error(`파일을 읽지 못했어요: ${e}`));
    file.onReady = (info: any) => {
      try {
        const vt = info.videoTracks?.[0];
        if (!vt) throw new Error('영상 트랙이 없어요.');
        const trak = file.getTrackById(vt.id);
        const samples: RawSample[] = trak.samples.map((s: any, i: number) => ({
          decodeIndex: i,
          cts: s.cts,
          isSync: !!s.is_sync,
          offset: s.offset,
          size: s.size,
        }));
        resolve({
          codec: vt.codec,
          codedWidth: vt.video?.width || vt.track_width,
          codedHeight: vt.video?.height || vt.track_height,
          timescale: vt.timescale,
          rotation: rotationOf(vt.matrix),
          description: descriptionOf(trak),
          samples,
          frames: buildFrames(samples, vt.timescale),
        });
      } catch (e) {
        reject(e);
      }
    };
    const ab = buffer as ArrayBuffer & { fileStart: number };
    ab.fileStart = 0;
    file.appendBuffer(ab);
    file.flush();
  });
}

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { toLocationCoordinates } from '@/lib/locationIdentity';
import prisma from '@/lib/prisma';
import { isValidUUID } from '@/lib/validators';
import type { FavoriteRequest } from '@/types/favorites';

const CoordinatesSchema = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
  name: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((value) => !value.includes('\0')), // PostgreSQL の text に NUL は入らず 500 になる
});

type LocationResult =
  | { success: true; locationId: string }
  | { success: false; response: NextResponse<{ error: string }> };

/**
 * 座標に対応する locations を返す。無ければ作る。
 *
 * 検索条件（丸め）はダッシュボード側の id 解決と同じ規則を使う。
 * ここだけ独自に丸めると「表示は未登録・DB は登録済み」がずれて 409 になる（#78）。
 *
 * 探してから作る2段階にすると、同じ座標への同時リクエストで行が重複する（#151）。
 * (latitude, longitude) の unique に対して INSERT ... ON CONFLICT DO NOTHING し、
 * 勝った行を引き直す。prisma の upsert は update が空だと SELECT → INSERT に
 * 展開されて同じ競合で P2002 を投げるので使わない。
 *
 * 港の経路では港のデータを正とし、港に結びついていない行の名前と port_id を港に揃える。
 * locations は全員で共有するので、座標の経路で先に作られた名前を残さない。
 * 丸めると同じ座標になる港があるので、別の港に結びついた行は書き換えない。
 */
async function findOrCreateLocation(
  latitude: number,
  longitude: number,
  name: string,
  portId: string | null,
): Promise<string> {
  const coordinates = toLocationCoordinates(latitude, longitude);

  await prisma.locations.createMany({
    data: {
      name,
      ...coordinates,
      region: null,
      prefecture: null,
      port_id: portId,
    },
    skipDuplicates: true,
  });

  if (portId) {
    await prisma.locations.updateMany({
      where: { ...coordinates, port_id: null },
      data: { name, port_id: portId },
    });
  }

  const location = await prisma.locations.findUniqueOrThrow({
    where: { latitude_longitude: coordinates },
    select: { id: true },
  });

  return location.id;
}

/**
 * 本文の形の検証だけを行う。DB を読まない。
 * 件数の上限の判定（422）より先に 400 を返すために、resolveLocationId から切り出してある。
 */
export function validateFavoriteRequest(
  body: FavoriteRequest,
): NextResponse<{ error: string }> | null {
  const { locationId, portId, coordinates } = body;

  if (!locationId && !portId && !coordinates) {
    return NextResponse.json(
      { error: 'locationId, portId, or coordinates is required' },
      { status: 400 },
    );
  }

  // 列は @db.Uuid。形式の違う値は DB 側の変換で失敗して 500 になるので先に弾く（#330）
  if (locationId && !isValidUUID(locationId)) {
    return NextResponse.json({ error: 'Invalid locationId' }, { status: 400 });
  }

  if (portId && !isValidUUID(portId)) {
    return NextResponse.json({ error: 'Invalid portId' }, { status: 400 });
  }

  // locationId があれば、ほかの指定は使わない
  if (!locationId && !portId && coordinates && !CoordinatesSchema.safeParse(coordinates).success) {
    return NextResponse.json({ error: 'Invalid coordinates' }, { status: 400 });
  }

  return null;
}

export async function resolveLocationId(body: FavoriteRequest): Promise<LocationResult> {
  const { locationId, portId, coordinates } = body;

  const invalid = validateFavoriteRequest(body);
  if (invalid) {
    return { success: false, response: invalid };
  }

  if (locationId) {
    return { success: true, locationId };
  }

  if (portId) {
    const port = await prisma.ports.findUnique({ where: { id: portId } });

    if (!port) {
      return {
        success: false,
        response: NextResponse.json({ error: 'Port not found' }, { status: 404 }),
      };
    }

    if (!port.latitude || !port.longitude) {
      return {
        success: false,
        response: NextResponse.json({ error: 'Port has no coordinates' }, { status: 400 }),
      };
    }

    return {
      success: true,
      locationId: await findOrCreateLocation(port.latitude, port.longitude, port.name, portId),
    };
  }

  if (coordinates) {
    const parsed = CoordinatesSchema.safeParse(coordinates);

    if (!parsed.success) {
      return {
        success: false,
        response: NextResponse.json({ error: 'Invalid coordinates' }, { status: 400 }),
      };
    }

    const { lat, lng, name } = parsed.data;

    return {
      success: true,
      locationId: await findOrCreateLocation(lat, lng, name, null),
    };
  }

  return {
    success: false,
    response: NextResponse.json({ error: 'Invalid request' }, { status: 400 }),
  };
}

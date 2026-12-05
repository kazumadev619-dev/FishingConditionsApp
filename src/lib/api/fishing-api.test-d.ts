// 型のテスト（#495）。`npm run type-check` が確かめる。実行はしない。
// Fishing-api の応答の data が、Next の今の型に代入できること。
// 通信は JSON なので、Next の型の Date は文字列になった形（Jsonified）で比べる。
import type { Jsonified } from '../cache/types';
import type { FormattedWeatherData } from '../openWeatherService';
import type { FormattedTideData } from '../tideService';
import type { paths } from './fishing-api.gen';

type Ok<Path extends '/api/weather' | '/api/conditions/tide'> =
  paths[Path]['get']['responses'][200]['content']['application/json'];

type CurrentWeather = Extract<Ok<'/api/weather'>, { type: 'current' }>;

// 仕様の type がリテラルでなくなると Extract は never になる。never はどの型にも代入できて
// 下の検査が素通りするので、never でないことを先に確かめる
export const currentWeatherExists: [CurrentWeather] extends [never] ? false : true = true;

export const weatherData = (data: CurrentWeather['data']): Jsonified<FormattedWeatherData> => data;

export const tideData = (data: Ok<'/api/conditions/tide'>['data']): Jsonified<FormattedTideData> =>
  data;

// forecast の data は上流の応答そのもの。中身は不明として読めること（Record<string, never> にしない）
export const forecastData = (data: {
  cod: string;
}): Extract<Ok<'/api/weather'>, { type: 'forecast' }>['data'] => data;

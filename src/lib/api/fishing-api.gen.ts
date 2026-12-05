/* oxlint-disable */
// biome-ignore-all lint: 生成物
// biome-ignore-all format: 生成物
// openapi/fishing-api.yaml から生成した。手で書き換えない（npm run openapi:gen）。

export interface paths {
    "/api/weather": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * 現在の天気か5日間の予報
         * @description OpenWeatherMap のキーが無ければ、クエリを確かめる前に 503（API_NOT_CONFIGURED）を返す。
         *     クエリの誤りは、lat と lon、type、units の順に確かめる。
         */
        get: operations["getWeather"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/conditions/tide": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * 港の潮汐
         * @description クエリの誤りは、prefectureCode と portCode の有無、それぞれの形、date、range の順に確かめる。
         */
        get: operations["getTide"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
}
export type webhooks = Record<string, never>;
export interface components {
    schemas: {
        ErrorResponse: {
            /** @description 利用者向けの文言。502・503・504 は code ごとの固定文言で、上流の本文は入れない */
            error: string;
            code?: components["schemas"]["ErrorCode"];
            /** @description HTTP のステータス。400 と 401、500 の一部、API_NOT_CONFIGURED だけに付く */
            status?: number;
            /** @description weather の 500・502・504 だけに付き、値は false */
            success?: boolean;
            /** @description 502・504 だけに付く。同じ要求をもう一度送ってよいか */
            retryable?: boolean;
        };
        /**
         * @description UNAUTHORIZED は内部トークンが無いか不正（401）。
         *     INVALID_PARAMS はクエリの誤り（400）、INTERNAL_ERROR は分類できない失敗（500）。
         *     TIMEOUT は 504、ほかの上流の失敗（RATE_LIMITED・SERVER_ERROR・CLIENT_ERROR・NETWORK_ERROR）は 502。
         *     API_NOT_CONFIGURED と DB_UNAVAILABLE は 503。
         * @enum {string}
         */
        ErrorCode: "UNAUTHORIZED" | "INVALID_PARAMS" | "INTERNAL_ERROR" | "API_NOT_CONFIGURED" | "DB_UNAVAILABLE" | "TIMEOUT" | "RATE_LIMITED" | "SERVER_ERROR" | "CLIENT_ERROR" | "NETWORK_ERROR";
        /**
         * Format: date-time
         * @description UTC、ミリ秒まで（JavaScript の Date#toJSON と同じ形）
         */
        Timestamp: string;
        WeatherResponse: components["schemas"]["WeatherCurrentResponse"] | components["schemas"]["WeatherForecastResponse"];
        WeatherCurrentResponse: {
            success: boolean;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "current";
            data: components["schemas"]["WeatherCurrent"];
            fromCache: boolean;
            fetchedAt: components["schemas"]["Timestamp"];
        };
        WeatherForecastResponse: {
            success: boolean;
            /**
             * @description discriminator enum property added by openapi-typescript
             * @enum {string}
             */
            type: "forecast";
            /** @description OpenWeatherMap の 5 day / 3 hour forecast の応答をそのまま入れる */
            data: Record<string, unknown>;
            fromCache: boolean;
            fetchedAt: components["schemas"]["Timestamp"];
        };
        /** @description Next の FormattedWeatherData（src/lib/openWeatherService.ts）と同じ形 */
        WeatherCurrent: {
            coordinates: components["schemas"]["Coordinates"];
            cityName: string;
            country: string;
            /** Format: double */
            temperature: number;
            /** Format: double */
            feelsLike: number;
            /** Format: double */
            tempMin: number;
            /** Format: double */
            tempMax: number;
            humidity: number;
            /** Format: double */
            pressure: number;
            /** Format: double */
            windSpeed: number;
            windDeg: number;
            /**
             * Format: double
             * @description 上流に無ければキーごと出さない
             */
            windGust?: number;
            cloudiness: number;
            visibility: number;
            weather: components["schemas"]["WeatherCondition"];
            /**
             * Format: double
             * @description 直近1時間の雨量（mm）。上流に無ければキーごと出さない
             */
            rain?: number;
            /**
             * Format: double
             * @description 直近1時間の雪量（mm）。上流に無ければキーごと出さない
             */
            snow?: number;
            sunrise: components["schemas"]["Timestamp"];
            sunset: components["schemas"]["Timestamp"];
            dataTime: components["schemas"]["Timestamp"];
            /** @description UTC からのずれ（秒） */
            timezone: number;
        };
        Coordinates: {
            /** Format: double */
            lat: number;
            /** Format: double */
            lon: number;
        };
        WeatherCondition: {
            id: number;
            main: string;
            description: string;
            icon: string;
        };
        TideResponse: {
            /** @enum {integer} */
            status: 200;
            data: components["schemas"]["TideData"];
            meta: components["schemas"]["CacheMeta"];
        };
        CacheMeta: {
            fromCache: boolean;
            fetchedAt: components["schemas"]["Timestamp"];
        };
        /** @description Next の FormattedTideData（src/lib/tideService.ts）と同じ形 */
        TideData: {
            port: components["schemas"]["TidePort"];
            tides: components["schemas"]["TideDay"][];
            dataTime: components["schemas"]["Timestamp"];
        };
        TidePort: {
            prefecture_code: string;
            port_code: string;
            port_name: string;
        };
        TideDay: {
            /** Format: date */
            date: string;
            daily: components["schemas"]["TideDaily"];
        };
        TideDaily: {
            sun: components["schemas"]["TideSun"];
            moon: components["schemas"]["TideMoon"];
            tide: components["schemas"]["TideEvent"][];
            /** @description 満潮 */
            flood: components["schemas"]["TideEvent"][];
            /** @description 干潮。キーの綴りは上流（tide736.net）と Next に合わせる */
            edd: components["schemas"]["TideEvent"][];
        };
        TideSun: {
            astro_twilight: string[];
            regular_twilight: string[];
            rise: string;
            midline: string;
            set: string;
        };
        TideMoon: {
            brightness: string;
            age: string;
            title: string;
            rise: string;
            midline: string;
            set: string;
            name: string | null;
        };
        TideEvent: {
            time: string;
            /**
             * Format: int64
             * @description ミリ秒
             */
            unix: number;
            /** Format: double */
            cm: number;
        };
    };
    responses: {
        /** @description エラー */
        Error: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/json": components["schemas"]["ErrorResponse"];
            };
        };
        /** @description エラー。400 と 503 以外（500・502・504）は success が false */
        WeatherError: {
            headers: {
                [name: string]: unknown;
            };
            content: {
                "application/json": components["schemas"]["ErrorResponse"];
            };
        };
    };
    parameters: never;
    requestBodies: never;
    headers: never;
    pathItems: never;
}
export type $defs = Record<string, never>;
export interface operations {
    getWeather: {
        parameters: {
            query: {
                lat: number;
                lon: number;
                type?: "current" | "forecast";
                units?: "standard" | "metric" | "imperial";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description 成功。type が current なら data は整形した天気、forecast なら上流の応答そのもの */
            200: {
                headers: {
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["WeatherResponse"];
                };
            };
            400: components["responses"]["WeatherError"];
            401: components["responses"]["Error"];
            500: components["responses"]["WeatherError"];
            502: components["responses"]["WeatherError"];
            503: components["responses"]["WeatherError"];
            504: components["responses"]["WeatherError"];
        };
    };
    getTide: {
        parameters: {
            query: {
                prefectureCode: string;
                portCode: string;
                /** @description 省略すると JST の今日 */
                date?: string;
                range?: "day" | "week" | "month";
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description 成功 */
            200: {
                headers: {
                    /** @description キャッシュから返したら private, max-age=3600、上流から取ったら private, max-age=300 */
                    "Cache-Control": "private, max-age=3600" | "private, max-age=300";
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["TideResponse"];
                };
            };
            400: components["responses"]["Error"];
            401: components["responses"]["Error"];
            500: components["responses"]["Error"];
            502: components["responses"]["Error"];
            503: components["responses"]["Error"];
            504: components["responses"]["Error"];
        };
    };
}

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
         * @description クエリの誤りは、lat と lon、type、units の順に確かめる。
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
         * @description クエリの誤りは、prefectureCode と portCode の有無、それぞれの形、date の形と範囲、range の順に確かめる。date で絞るのは基準の日付だけで、week と month に含まれる日は絞らない。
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
    "/api/scores": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * 釣りやすさスコア
         * @description クエリの誤りは、lat と lon、prefectureCode と portCode の有無、それぞれの形、date の形と範囲の順に確かめる。
         *     天気と潮汐は並べて取る。どちらかが失敗したら、もう片方の完了を待ってから失敗にする
         *     （両方失敗なら天気の失敗を理由にする）。スコアは、両方取れたときだけ出す。
         *     date が今日（JST）なら現在時刻で、今日より後なら JST 9:00 で計算する。
         *     Server-Timing（scores;dur=ミリ秒）は、内部トークンの 401 を除く応答に付く。
         */
        get: operations["getScores"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/ports": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * 港の一覧
         * @description prefecture_code、port_code の順で返す。入力の検証はせず、当たる港が無ければ空の一覧を返す（Next と同じ）。
         */
        get: operations["getPorts"];
        put?: never;
        post?: never;
        delete?: never;
        options?: never;
        head?: never;
        patch?: never;
        trace?: never;
    };
    "/api/locations/search": {
        parameters: {
            query?: never;
            header?: never;
            path?: never;
            cookie?: never;
        };
        /**
         * 地名か住所から場所を探す
         * @description クエリの誤りは、q の有無、2文字以上、200文字以下、制御文字、limit の形、limit が1以上の順に確かめる。
         *     文字数は JavaScript の length と同じく UTF-16 の単位で数える。
         *     上流には前後の空白を除いた q を送り、japan も 日本 も含まなければ ", Japan" を足す。
         *     空白を除くと2文字に満たない q は 500 になる（Next と同じ）。
         *     Server-Timing（locations-search;dur=ミリ秒）は、内部トークンの 401 を除く応答に付く。
         */
        get: operations["searchLocations"];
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
        LocationSearchResponse: {
            /** @enum {integer} */
            status: 200;
            data: components["schemas"]["LocationSearchResult"][];
            meta: components["schemas"]["LocationSearchMeta"];
        };
        LocationSearchMeta: {
            /** @description 受け取った q のまま */
            query: string;
            count: number;
            fromCache: boolean;
            fetchedAt: components["schemas"]["Timestamp"];
        };
        /** @description Next の LocationSearchResult（src/types/location.ts）と同じ形 */
        LocationSearchResult: {
            place_id: string;
            /** @description 上流に無ければキーごと出さない */
            name?: string;
            formatted_address: string;
            /** Format: double */
            latitude: number;
            /** Format: double */
            longitude: number;
            address_components: components["schemas"]["LocationAddressComponents"];
            /** @description ROOFTOP・RANGE_INTERPOLATED・GEOMETRIC_CENTER・APPROXIMATE のどれか */
            location_type: string;
        };
        /** @description 上流に無い項目はキーごと出さない */
        LocationAddressComponents: {
            /** @description 国コード（short_name） */
            country?: string;
            prefecture?: string;
            city?: string;
            street?: string;
        };
        PortsResponse: {
            ports: components["schemas"]["Port"][];
            /** @description ports の件数 */
            total: number;
        };
        Port: {
            /** Format: uuid */
            id: string;
            name: string;
            prefecture_code: string;
            prefecture_name: string | null;
            port_code: string;
            /** Format: double */
            latitude: number | null;
            /** Format: double */
            longitude: number | null;
        };
        ErrorResponse: {
            /** @description 利用者向けの文言。502・503・504 は code ごとの固定文言で、上流の本文は入れない */
            error: string;
            code?: components["schemas"]["ErrorCode"];
            /** @description HTTP のステータス。400 と 401、500 の一部だけに付く */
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
         *     DB_UNAVAILABLE は 503。
         * @enum {string}
         */
        ErrorCode: "UNAUTHORIZED" | "INVALID_PARAMS" | "INTERNAL_ERROR" | "DB_UNAVAILABLE" | "TIMEOUT" | "RATE_LIMITED" | "SERVER_ERROR" | "CLIENT_ERROR" | "NETWORK_ERROR";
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
        ScoringResponse: {
            score: components["schemas"]["FishingScore"];
            /** @description 天気と潮汐がどちらもキャッシュから来たか（スコアのキャッシュに入った時点の値） */
            fromCache: boolean;
        };
        /** @description Next の FishingScore（src/types/scoring.ts）と同じ形 */
        FishingScore: {
            score: number;
            /** @enum {string} */
            rank: "excellent" | "good" | "fair" | "poor" | "bad";
            components: components["schemas"]["ScoreComponents"];
            explanation: string;
            bestComponent: components["schemas"]["ScoreComponentName"];
            worstComponent: components["schemas"]["ScoreComponentName"];
            /** @description 潮回り。当日の潮汐が無ければキーごと出さない */
            tideName?: string;
            /** @description 月齢（tide736 の文字列のまま）。当日の潮汐が無ければキーごと出さない */
            moonAge?: string;
            calculatedAt: components["schemas"]["Timestamp"];
        };
        ScoreComponents: {
            /**
             * Format: double
             * @description 0〜40。小数を含む
             */
            tide: number;
            /**
             * Format: double
             * @description 0〜35
             */
            weather: number;
            /**
             * Format: double
             * @description 0〜25
             */
            time: number;
        };
        /** @enum {string} */
        ScoreComponentName: "tide" | "weather" | "time";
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
                /** @description JST の今日から7日後まで。省略すると JST の今日 */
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
    getScores: {
        parameters: {
            query: {
                lat: number;
                lon: number;
                prefectureCode: string;
                portCode: string;
                /** @description JST の今日から7日後まで。省略すると JST の今日 */
                date?: string;
                /** @description true のときだけ、スコアのキャッシュを読まず、書かない。天気と潮汐のキャッシュは使う（Next と同じ） */
                skipCache?: string;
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
                    /** @description キャッシュを使ったら private, max-age=1800、skipCache=true なら no-store */
                    "Cache-Control": "private, max-age=1800" | "no-store";
                    /** @description スコアをキャッシュから返したか */
                    "X-From-Cache": "true" | "false";
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["ScoringResponse"];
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
    getPorts: {
        parameters: {
            query?: {
                /** @description 省略か空なら全部の港 */
                prefecture_code?: string;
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
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["PortsResponse"];
                };
            };
            401: components["responses"]["Error"];
            500: components["responses"]["Error"];
            503: components["responses"]["Error"];
        };
    };
    searchLocations: {
        parameters: {
            query: {
                q: string;
                /** @description 数字だけ。省略か空なら10。50を超える値は50にする */
                limit?: string;
            };
            header?: never;
            path?: never;
            cookie?: never;
        };
        requestBody?: never;
        responses: {
            /** @description 成功。当たる場所が無ければ data は空 */
            200: {
                headers: {
                    /** @description キャッシュから返したら private, max-age=3600、上流から取ったら private, max-age=300 */
                    "Cache-Control": "private, max-age=3600" | "private, max-age=300";
                    [name: string]: unknown;
                };
                content: {
                    "application/json": components["schemas"]["LocationSearchResponse"];
                };
            };
            400: components["responses"]["Error"];
            401: components["responses"]["Error"];
            500: components["responses"]["Error"];
            502: components["responses"]["Error"];
            504: components["responses"]["Error"];
        };
    };
}

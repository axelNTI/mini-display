import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useState } from "react";

interface WeatherApiResponse {
  current: {
    time: string;
    temperature_2m: number;
    apparent_temperature: number;
    weather_code: number;
  };
  hourly: {
    time: string[];
    temperature_2m: number[];
    weather_code: number[];
    precipitation_probability: (number | null)[];
    precipitation?: (number | null)[];
  };
  daily: {
    temperature_2m_max: number[];
    temperature_2m_min: number[];
  };
}

interface WeatherHour {
  time: string;
  temperature: number;
  weatherCode: number;
  precipitationProbability: number | null;
  precipitation: number | null;
}

interface WeatherData {
  current: {
    temperature: number;
    apparentTemperature: number;
    weatherCode: number;
  };
  currentHourPrecipitation: {
    probability: number | null;
    amount: number | null;
  };
  nextHours: WeatherHour[];
  high: number;
  low: number;
}

const weatherUrl =
  "https://api.open-meteo.com/v1/forecast?latitude=59.8586&longitude=17.6386&current=temperature_2m,apparent_temperature,weather_code&hourly=temperature_2m,weather_code,precipitation_probability,precipitation&daily=temperature_2m_max,temperature_2m_min&timezone=Europe%2FStockholm&forecast_days=2";
const smhiUrl = "https://www.smhi.se/vader/prognoser-och-varningar/vaderprognos/q/Uppsala/2666199";

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;

const isNumberArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every((item) => typeof item === "number" && Number.isFinite(item));

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string");

const isProbabilityArray = (value: unknown): value is (number | null)[] =>
  Array.isArray(value) && value.every((item) => item === null || (typeof item === "number" && Number.isFinite(item)));

const isWeatherApiResponse = (value: unknown): value is WeatherApiResponse => {
  if (!isRecord(value) || !isRecord(value.current) || !isRecord(value.hourly) || !isRecord(value.daily)) {
    return false;
  }

  return (
    typeof value.current.time === "string" &&
    typeof value.current.temperature_2m === "number" &&
    typeof value.current.apparent_temperature === "number" &&
    typeof value.current.weather_code === "number" &&
    isStringArray(value.hourly.time) &&
    isNumberArray(value.hourly.temperature_2m) &&
    isNumberArray(value.hourly.weather_code) &&
    isProbabilityArray(value.hourly.precipitation_probability) &&
    (value.hourly.precipitation === undefined || isProbabilityArray(value.hourly.precipitation)) &&
    isNumberArray(value.daily.temperature_2m_max) &&
    isNumberArray(value.daily.temperature_2m_min)
  );
};

const getWeatherDescription = (code: number) => {
  if (code === 0) return { label: "Clear sky", icon: "☀️" };
  if (code === 1) return { label: "Mainly clear", icon: "🌤️" };
  if (code === 2) return { label: "Partly cloudy", icon: "⛅" };
  if (code === 3) return { label: "Overcast", icon: "☁️" };
  if (code === 45 || code === 48) return { label: "Fog", icon: "🌫️" };
  if (code >= 51 && code <= 57) return { label: "Drizzle", icon: "🌦️" };
  if (code >= 61 && code <= 67) return { label: "Rain", icon: "🌧️" };
  if (code >= 71 && code <= 77) return { label: "Snow", icon: "❄️" };
  if (code >= 80 && code <= 82) return { label: "Rain showers", icon: "🌧️" };
  if (code === 85 || code === 86) return { label: "Snow showers", icon: "🌨️" };
  if (code >= 95 && code <= 99) return { label: "Thunderstorm", icon: "⛈️" };
  return { label: "Weather unavailable", icon: "—" };
};

const toWeatherData = (response: WeatherApiResponse): WeatherData => {
  const firstFutureHour = response.hourly.time.findIndex((time) => time > response.current.time);
  const currentHourIndex = firstFutureHour - 1;
  const currentHourProbability = response.hourly.precipitation_probability[currentHourIndex] ?? null;
  const currentHourAmount = response.hourly.precipitation?.[currentHourIndex] ?? null;
  const nextHours = ([1, 2, 3] as const).map((hoursAhead) => {
    const index = firstFutureHour + hoursAhead - 1;
    const time = response.hourly.time[index];
    const temperature = response.hourly.temperature_2m[index];
    const weatherCode = response.hourly.weather_code[index];
    const precipitationProbability = response.hourly.precipitation_probability[index];
    const precipitation = response.hourly.precipitation?.[index] ?? null;

    if (
      firstFutureHour < 0 ||
      typeof time !== "string" ||
      typeof temperature !== "number" ||
      typeof weatherCode !== "number" ||
      typeof precipitation !== "number" ||
      (typeof precipitationProbability !== "number" && precipitationProbability !== null)
    ) {
      throw new Error("Hourly weather forecast is incomplete");
    }

    return {
      time: time.slice(11, 16),
      temperature,
      weatherCode,
      precipitationProbability,
      precipitation,
    };
  });
  const high = response.daily.temperature_2m_max[0];
  const low = response.daily.temperature_2m_min[0];

  if (!Number.isFinite(response.current.temperature_2m) || !Number.isFinite(high) || !Number.isFinite(low)) {
    throw new Error("Weather response is missing temperature data");
  }

  return {
    current: {
      temperature: response.current.temperature_2m,
      apparentTemperature: response.current.apparent_temperature,
      weatherCode: response.current.weather_code,
    },
    currentHourPrecipitation: {
      probability: currentHourProbability,
      amount: currentHourAmount,
    },
    nextHours,
    high,
    low,
  };
};

const formatTemperature = (temperature: number) => `${Math.round(temperature)}°`;

export default function Weather() {
  const [weather, setWeather] = useState<WeatherData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let hasLoadedData = false;
    let refreshTimeout: ReturnType<typeof setTimeout>;
    let requestController: AbortController | undefined;

    const updateWeather = async () => {
      requestController = new AbortController();
      let timedOut = false;
      const requestTimeout = setTimeout(() => {
        timedOut = true;
        requestController?.abort();
      }, 10_000);
      let shouldRetrySoon = false;

      try {
        const response = await fetch(weatherUrl, { signal: requestController.signal });
        if (!response.ok) throw new Error(`Weather request failed (${response.status})`);

        const result: unknown = await response.json();
        if (!isWeatherApiResponse(result)) throw new Error("Weather service returned invalid data");

        const nextWeather = toWeatherData(result);
        if (active) {
          setWeather(nextWeather);
          setError(null);
          hasLoadedData = true;
        }
      } catch (requestError) {
        if (active) {
          shouldRetrySoon = !hasLoadedData;
          if (!requestController.signal.aborted || timedOut) {
            setError(
              timedOut
                ? "Weather request timed out"
                : requestError instanceof Error
                  ? requestError.message
                  : "Could not load weather",
            );
          }
        }
      } finally {
        clearTimeout(requestTimeout);
        if (active) refreshTimeout = setTimeout(updateWeather, shouldRetrySoon ? 60_000 : 15 * 60 * 1000);
      }
    };

    void updateWeather();

    return () => {
      active = false;
      clearTimeout(refreshTimeout);
      requestController?.abort();
    };
  }, []);

  const openSmhi = async () => {
    setLinkError(null);
    try {
      await openUrl(smhiUrl);
    } catch (openError) {
      setLinkError(openError instanceof Error ? openError.message : "Could not open SMHI");
    }
  };

  return (
    <div className="transparent rd-4 flex h-full min-h-0 flex-col gap-5 p-6 text-white">
      <header className="flex items-center justify-between">
        <h2 className="text-xl font-medium tracking-wide">Uppsala</h2>
        <button
          type="button"
          aria-label="Open Uppsala forecast on SMHI"
          onClick={() => void openSmhi()}
          className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/5 px-3 py-1.5 text-sm font-semibold text-white shadow-sm backdrop-blur transition hover:border-white/30 hover:bg-white/10 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
        >
          <span>SMHI forecast</span>
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            fill="none"
            className="h-3.5 w-3.5"
          >
            <path
              d="M9 3h4v4M13 3 7 9M12 9v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth="1.5"
            />
          </svg>
        </button>
      </header>

      {weather ? (
        <>
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center">
            <p className="text-[7rem] font-semibold leading-none tabular-nums">
              {formatTemperature(weather.current.temperature)}
            </p>
            <p className="mt-3 text-xl text-white/80">
              {getWeatherDescription(weather.current.weatherCode).icon}{" "}
              {getWeatherDescription(weather.current.weatherCode).label}
            </p>
            <p className="mt-1 text-base font-medium text-white/85">
              Feels like {formatTemperature(weather.current.apparentTemperature)}
            </p>
            <p className="mt-2 text-sm font-medium text-white/75">
              {weather.currentHourPrecipitation?.probability ?? "—"}% chance ·{" "}
              {weather.currentHourPrecipitation?.amount == null
                ? "—"
                : `${weather.currentHourPrecipitation.amount.toFixed(1)} mm`}
            </p>
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            {weather.nextHours.map((hour) => (
              <div
                key={hour.time}
                className="rounded-lg bg-white/10 p-3"
              >
                <p className="text-sm font-medium tabular-nums text-white/85">{hour.time}</p>
                <p className="mt-1 text-2xl">{getWeatherDescription(hour.weatherCode).icon}</p>
                <p className="text-xl tabular-nums">{formatTemperature(hour.temperature)}</p>
                {hour.precipitationProbability !== null && (
                  <p className="text-sm font-medium text-white/85">{hour.precipitationProbability}% rain</p>
                )}
                <p className="text-sm font-medium text-white/85">
                  {hour.precipitation === null ? "—" : `${hour.precipitation.toFixed(1)} mm`}
                </p>
              </div>
            ))}
          </div>

          <p className="text-center text-base font-medium text-white/90">
            H {formatTemperature(weather.high)} · L {formatTemperature(weather.low)}
          </p>
        </>
      ) : (
        <p className="flex flex-1 items-center justify-center text-center text-white/70">
          {error ? `Weather unavailable: ${error}` : "Loading weather…"}
        </p>
      )}

      {weather && error && <p className="text-center text-sm font-medium text-amber-200">Update failed: {error}</p>}
      {linkError && (
        <p
          role="alert"
          className="text-center text-sm font-medium text-red-200"
        >
          {linkError}
        </p>
      )}
    </div>
  );
}

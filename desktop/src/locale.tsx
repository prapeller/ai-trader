import {createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode} from 'react'
import {ru, en} from './strings'
import {englishMessage} from './messages'

type Language = 'ru' | 'en'
const key = 'ai-trader.interface-language'
const Locale = createContext<{
  language: Language
  changeLanguage: (value: Language) => void
  saved: boolean
} | null>(null)

function initialLanguage(): Language {
  try {
    return localStorage.getItem(key) === 'en' ? 'en' : 'ru'
  } catch {
    return 'ru'
  }
}

export function LanguageProvider({children}: {children: ReactNode}) {
  const [language, setLanguage] = useState(initialLanguage)
  const [saved, setSaved] = useState(true)
  useLayoutEffect(() => {
    document.documentElement.lang = language
  }, [language])

  function changeLanguage(value: Language) {
    setLanguage(value)
    try {
      localStorage.setItem(key, value)
      setSaved(true)
    } catch {
      setSaved(false)
    }
  }
  return <Locale.Provider value={{language, changeLanguage, saved}}>{children}</Locale.Provider>
}

function translations(language: Language) {
  const t = language === 'ru' ? ru : en
  const locale = language === 'ru' ? 'ru-RU' : 'en-US'
  const time = new Intl.DateTimeFormat(locale, {
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
  })
  const stamp = (seconds:number) => time.format(seconds * 1000)
  const fmt = (n:string | number, digits = 8) =>
    Number(n).toLocaleString(locale, {maximumFractionDigits:digits})
  const names = {level:t.level, fib:t.fib, trend:t.trend, zone:t.zone}
  const steps = ['1','3','5','15','30','60','240','D'].map(id => {
    const label = id === 'D' ? '1'+t.dayShort :
      Number(id) >= 60 ? Number(id)/60+t.hourShort : id+t.minShort
    return [id,label]
  })
  const intervalName = (id:string) => steps.find(step => step[0] === id)?.[1]
  const statuses:Record<string,string> = {
    waiting:t.waiting, sending:t.sending, active:t.active, review:t.review, cancelling:t.cancelling
  }
  const statusName = (value:string) => statuses[value] ?? value
  const orderStates:Record<string,string> = language === 'ru' ? {
    draft:'Черновик', sending:t.sending, accepted:'Запрос принят', New:'Выставлена',
    PartiallyFilled:'Исполнена частично', Filled:'Исполнена', Cancelled:'Отменена',
    PartiallyFilledCanceled:'Исполнена частично, остаток отменён', Rejected:'Отклонена', Deactivated:'Снята'
  } : {
    draft:'Draft', sending:t.sending, accepted:'Request accepted',
    PartiallyFilled:'Partially filled', PartiallyFilledCanceled:'Partially filled, remainder canceled'
  }
  const orderStatus = (value:string) => orderStates[value] ?? value
  const localize = (value:string) => language === 'en' ? englishMessage(value) : value
  return {t, locale, fmt, stamp, names, steps, intervalName, statusName, orderStatus, localize}
}

export function useLocale() {
  const context = useContext(Locale)
  if (!context) throw new Error('LanguageProvider is missing')
  const labels = useMemo(() => translations(context.language), [context.language])
  return {...context, ...labels}
}

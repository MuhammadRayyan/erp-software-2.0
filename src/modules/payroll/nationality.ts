import { ISO_COUNTRIES } from "@/modules/einvoicing/domain/codelists/generated/countries";

/** What people from these countries are called: the ones most staff in the UAE come from (browser-safe). */
const PEOPLE: Record<string, string> = {
  AE: "Emirati UAE", SA: "Saudi KSA", OM: "Omani", KW: "Kuwaiti", QA: "Qatari", BH: "Bahraini",
  IN: "Indian", PK: "Pakistani", BD: "Bangladeshi", PH: "Filipino Filipina", NP: "Nepali Nepalese", LK: "Sri Lankan", EG: "Egyptian", SD: "Sudanese", SY: "Syrian", JO: "Jordanian", LB: "Lebanese", PS: "Palestinian",
  YE: "Yemeni", IQ: "Iraqi", IR: "Iranian", AF: "Afghan", MA: "Moroccan", TN: "Tunisian", DZ: "Algerian", ET: "Ethiopian", KE: "Kenyan", UG: "Ugandan", NG: "Nigerian", GH: "Ghanaian", CM: "Cameroonian",
  CN: "Chinese", ID: "Indonesian", VN: "Vietnamese", TH: "Thai", MM: "Burmese", UZ: "Uzbek", RU: "Russian", GB: "British UK", US: "American USA", FR: "French", TR: "Turkish", ZA: "South African",
};
/** The UAE and the other countries of the Gulf Cooperation Council. */
const GCC = ["AE", "SA", "OM", "KW", "QA", "BH"];

const words = (text: string) => text.toLowerCase().replace(/\./g, "").trim();
const PENSION = new Set(ISO_COUNTRIES.filter(({ code }) => GCC.includes(code)).flatMap(({ code, name }) => [name, ...PEOPLE[code].split(" ")]).map(words));

/** UAE and GCC nationals come under the pension law in place of gratuity (Labour Law, Article 51(1)): by the list's name, or as people write it. */
export const comesUnderPensionLaw = (nationality: string | null | undefined) => PENSION.has(words(nationality ?? "").replace(/ national$/, ""));

const NAMES = ISO_COUNTRIES.map(({ code, name }) => ({ value: name, label: name, keywords: PEOPLE[code] ? [PEOPLE[code]] : [] })).sort((a, b) => a.label.localeCompare(b.label));
/** The countries, and first what an employee has already when it was typed. */
export const nationalityOptions = (current: string) => (current && !NAMES.some((option) => option.value === current) ? [{ value: current, label: current, keywords: [] }, ...NAMES] : NAMES);

/**
 * Common UAE issuing authorities for a party's legal registration (sent as
 * `schemeAgencyName`). Offered as suggestions only: the field stays free text
 * so a missing or new authority, or a passport's issuing country, can be typed.
 */
export const UAE_ISSUING_AUTHORITIES = [
  // Mainland economic departments
  "Abu Dhabi Department of Economic Development (ADDED)",
  "Dubai Department of Economy and Tourism (DET)",
  "Sharjah Economic Development Department (SEDD)",
  "Ajman Department of Economic Development",
  "Umm Al Quwain Department of Economic Development",
  "Ras Al Khaimah Department of Economic Development",
  "Fujairah Department of Economic Development",
  // Federal
  "Federal Authority for Identity, Citizenship, Customs and Port Security (ICP)",
  "Ministry of Economy",
  "UAE Cabinet",
  // Financial free zones
  "Abu Dhabi Global Market (ADGM)",
  "Dubai International Financial Centre (DIFC)",
  // Abu Dhabi free zones
  "Khalifa Economic Zones Abu Dhabi (KEZAD)",
  "Masdar City Free Zone",
  "twofour54 Abu Dhabi",
  "Abu Dhabi Airport Free Zone (ADAFZ)",
  // Dubai free zones
  "Dubai Multi Commodities Centre (DMCC)",
  "Jebel Ali Free Zone Authority (JAFZA)",
  "Dubai Airport Free Zone Authority (DAFZA)",
  "Dubai Silicon Oasis Authority (DSOA)",
  "Dubai South Free Zone",
  "Dubai World Trade Centre Authority (DWTCA)",
  "Dubai Development Authority (DDA)",
  "Dubai Healthcare City Authority (DHCA)",
  "Dubai Maritime City Authority",
  "International Free Zone Authority (IFZA)",
  "Meydan Free Zone",
  "Dubai CommerCity",
  // Northern emirates free zones
  "Sharjah Airport International Free Zone (SAIF Zone)",
  "Hamriyah Free Zone Authority",
  "Sharjah Media City (Shams)",
  "Sharjah Publishing City Free Zone",
  "Sharjah Research, Technology and Innovation Park",
  "Ajman Free Zone Authority",
  "Ajman Media City Free Zone",
  "Umm Al Quwain Free Trade Zone",
  "Ras Al Khaimah Economic Zone (RAKEZ)",
  "RAK International Corporate Centre (RAK ICC)",
  "Fujairah Free Zone Authority",
  "Creative City Fujairah",
] as const;

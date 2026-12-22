/* The colour names xcolor loads on request: dvipsnames (its CMYK values as
 * sRGB) and svgnames. */
const table = (s) => s.trim().split(/\s+/).map((x) => x.split(':'));

export const DVIPS = table(`
  GreenYellow:D9FF4F Yellow:FFFF00 Goldenrod:FFE629 Dandelion:FFB529 Apricot:FFAD7A Peach:FF804D Melon:FF8A80 YellowOrange:FF9400 Orange:FF6321
  BurntOrange:FF7D00 Bittersweet:C23000 RedOrange:FF3B21 Mahogany:A61916 Maroon:AD1737 BrickRed:B8140B Red:FF0000 OrangeRed:FF0080 RubineRed:FF00DE
  WildStrawberry:FF0A9C Salmon:FF789E CarnationPink:FF5EFF Magenta:FF00FF VioletRed:FF30FF Rhodamine:FF2EFF Mulberry:A519FA RedViolet:9D11A8
  Fuchsia:7C15EB Lavender:FF85FF Thistle:E069FF Orchid:AD5CFF DarkOrchid:9933CC Purple:8C24FF Plum:8000FF Violet:361FFF RoyalPurple:4019FF
  BlueViolet:2216F5 Periwinkle:6E73FF CadetBlue:616EC4 CornflowerBlue:59DEFF MidnightBlue:037E91 NavyBlue:0F75FF RoyalBlue:0080FF Blue:0000FF
  Cerulean:0FE3FF Cyan:00FFFF ProcessBlue:0AFFFF SkyBlue:61FFE0 Turquoise:26FFCC TealBlue:23FAA5 Aquamarine:2EFFB2 BlueGreen:26FFAB Emerald:00FF80
  JungleGreen:03FF7A SeaGreen:4FFF80 Green:00FF00 ForestGreen:14E01B PineGreen:0FBF4E LimeGreen:80FF00 YellowGreen:8FFF42 SpringGreen:BDFF3D
  OliveGreen:379908 RawSienna:8C2700 Sepia:4D0D00 Brown:661300 Tan:DB9470 Gray:808080 Black:000000 White:FFFFFF
`);

export const SVG = table(`
  AliceBlue:F0F8FF AntiqueWhite:FAEBD7 Aqua:00FFFF Aquamarine:7FFFD4 Azure:F0FFFF Beige:F5F5DC Bisque:FFE4C4 Black:000000 BlanchedAlmond:FFEBCD
  Blue:0000FF BlueViolet:8A2BE2 Brown:A52A2A BurlyWood:DEB887 CadetBlue:5F9EA0 Chartreuse:7FFF00 Chocolate:D2691E Coral:FF7F50 CornflowerBlue:6495ED
  Cornsilk:FFF8DC Crimson:DC143C Cyan:00FFFF DarkBlue:00008B DarkCyan:008B8B DarkGoldenrod:B8860B DarkGray:A9A9A9 DarkGreen:006400 DarkGrey:A9A9A9
  DarkKhaki:BDB76B DarkMagenta:8B008B DarkOliveGreen:556B2F DarkOrange:FF8C00 DarkOrchid:9932CC DarkRed:8B0000 DarkSalmon:E9967A DarkSeaGreen:8FBC8F
  DarkSlateBlue:483D8B DarkSlateGray:2F4F4F DarkSlateGrey:2F4F4F DarkTurquoise:00CED1 DarkViolet:9400D3 DeepPink:FF1493 DeepSkyBlue:00BFFF
  DimGray:696969 DimGrey:696969 DodgerBlue:1E90FF FireBrick:B22222 FloralWhite:FFFAF0 ForestGreen:228B22 Fuchsia:FF00FF Gainsboro:DCDCDC
  GhostWhite:F8F8FF Gold:FFD700 Goldenrod:DAA520 Gray:808080 Green:008000 GreenYellow:ADFF2F Grey:808080 Honeydew:F0FFF0 HotPink:FF69B4 IndianRed:CD5C5C
  Indigo:4B0082 Ivory:FFFFF0 Khaki:F0E68C Lavender:E6E6FA LavenderBlush:FFF0F5 LawnGreen:7CFC00 LemonChiffon:FFFACD LightBlue:ADD8E6 LightCoral:F08080
  LightCyan:E0FFFF LightGoldenrod:EEDD82 LightGoldenrodYellow:FAFAD2 LightGray:D3D3D3 LightGreen:90EE90 LightGrey:D3D3D3 LightPink:FFB6C1
  LightSalmon:FFA07A LightSeaGreen:20B2AA LightSkyBlue:87CEFA LightSlateBlue:8470FF LightSlateGray:778899 LightSlateGrey:778899 LightSteelBlue:B0C4DE
  LightYellow:FFFFE0 Lime:00FF00 LimeGreen:32CD32 Linen:FAF0E6 Magenta:FF00FF Maroon:800000 MediumAquamarine:66CDAA MediumBlue:0000CD
  MediumOrchid:BA55D3 MediumPurple:9370DB MediumSeaGreen:3CB271 MediumSlateBlue:7B68EE MediumSpringGreen:00FA9A MediumTurquoise:48D1CC
  MediumVioletRed:C71585 MidnightBlue:191970 MintCream:F5FFFA MistyRose:FFE4E1 Moccasin:FFE4B5 NavajoWhite:FFDEAD Navy:000080 NavyBlue:000080
  OldLace:FDF5E6 Olive:808000 OliveDrab:6B8E23 Orange:FFA500 OrangeRed:FF4500 Orchid:DA70D6 PaleGoldenrod:EEE8AA PaleGreen:98FB98 PaleTurquoise:AFEEEE
  PaleVioletRed:DB7093 PapayaWhip:FFEFD5 PeachPuff:FFDAB9 Peru:CD853F Pink:FFC0CB Plum:DDA0DD PowderBlue:B0E0E6 Purple:800080 Red:FF0000
  RosyBrown:BC8F8F RoyalBlue:4169E1 SaddleBrown:8B4513 Salmon:FA8072 SandyBrown:F4A460 SeaGreen:2E8B57 Seashell:FFF5EE Sienna:A0522D Silver:C0C0C0
  SkyBlue:87CEEB SlateBlue:6A5ACD SlateGray:708090 SlateGrey:708090 Snow:FFFAFA SpringGreen:00FF7F SteelBlue:4682B4 Tan:D2B48C Teal:008080
  Thistle:D8BFD8 Tomato:FF6347 Turquoise:40E0D0 Violet:EE82EE VioletRed:D02090 Wheat:F5DEB2 White:FFFFFF WhiteSmoke:F5F5F5 Yellow:FFFF00
  YellowGreen:9ACD32`);

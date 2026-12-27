import type { Project } from './project';

const palettes = {
  sea: ['#0d2236', '#12555b', '#3ee1cd', '#88b6e6'],
  plum: ['#251735', '#572955', '#ffc067', '#caafff'],
  blue: ['#081e4d', '#234598', '#ffdc62', '#96cfff'],
};

export const fontStacks = {
  classic: 'Cairo, Tahoma, sans-serif',
  madar: '"IBM Plex Sans Arabic", Tahoma, sans-serif',
  serif: '"Traditional Arabic", "Times New Roman", serif',
};

export function videoPalette(project: Project) {
  const [base, wash, accent, secondary] = palettes[project.style];
  return { base, wash, accent: project.colors?.accent ?? accent, secondary: project.colors?.secondary ?? secondary };
}

function luminance(hex: string) {
  const [red, green, blue] = [1, 3, 5].map(offset => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return .2126 * red + .7152 * green + .0722 * blue;
}

// A readability cue against both gradient stops. Photos still need visual review.
export function colorWarning(project: Project) {
  if (!project.colors) return;
  const { base, wash, accent, secondary } = videoPalette(project);
  const lowContrast = [accent, secondary].some(color => [base, wash].some(background => {
    const a = luminance(color);
    const b = luminance(background);
    return (Math.max(a, b) + .05) / (Math.min(a, b) + .05) < 3;
  }));
  if (lowContrast) return 'التباين ضعيف مع الخلفية. جرّب لونًا أفتح ثم راجع المعاينة.';
  if (accent.toLowerCase() === secondary.toLowerCase()) return 'اختر لونين مختلفين لتمييز القيم في الرسوم.';
}

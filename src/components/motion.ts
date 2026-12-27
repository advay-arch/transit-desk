'use client';
import { gsap } from 'gsap';
import { Flip } from 'gsap/Flip';
import { useGSAP } from '@gsap/react';

gsap.registerPlugin(useGSAP, Flip);
export { gsap, Flip, useGSAP };
/** Every tween is gated on this: with reduced motion the UI simply changes state. */
export const motionOk = () => typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

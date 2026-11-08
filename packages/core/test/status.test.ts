import { describe, expect, it } from 'vitest';
import { displayStatus, overallStatus } from '../src/status';

describe('displayStatus', () => {
  it('maps a healthy monitor to operational', () => {
    expect(displayStatus({ status: 'up', failStreak: 0 })).toBe('operational');
  });

  it('flags a monitor that is failing but has not opened an incident yet as degraded', () => {
    expect(displayStatus({ status: 'up', failStreak: 2 })).toBe('degraded');
  });

  it('maps an open incident to down', () => {
    expect(displayStatus({ status: 'down', failStreak: 5 })).toBe('down');
  });

  it('keeps monitors that were never checked as unknown', () => {
    expect(displayStatus({ status: 'unknown', failStreak: 0 })).toBe('unknown');
  });
});

describe('overallStatus', () => {
  it('is unknown without monitors', () => {
    expect(overallStatus([])).toBe('unknown');
  });

  it('is operational when everything is operational', () => {
    expect(overallStatus(['operational', 'operational'])).toBe('operational');
  });

  it('is degraded when something is degraded but nothing is down', () => {
    expect(overallStatus(['operational', 'degraded'])).toBe('degraded');
  });

  it('is a partial outage when some monitors are down', () => {
    expect(overallStatus(['operational', 'down'])).toBe('partial_outage');
    expect(overallStatus(['degraded', 'down'])).toBe('partial_outage');
  });

  it('is a major outage when every known monitor is down', () => {
    expect(overallStatus(['down', 'down'])).toBe('major_outage');
  });

  it('does not let monitors that are still pending drag the page down', () => {
    expect(overallStatus(['operational', 'unknown'])).toBe('operational');
    expect(overallStatus(['down', 'unknown'])).toBe('major_outage');
    expect(overallStatus(['unknown', 'unknown'])).toBe('unknown');
  });
});

import { describe, expect, it } from 'vitest';
import { joinedText, namesText, showingText, shownOnText } from '../../src/admin/presence_words.ts';

// What the admin page says of the browsers and apps online, and of what they show (hub-usability.md HB-18).

const kitchen = { name: 'Kitchen tablet', online: true, showing: ['Kitchen'] };
const hall = { name: 'Hall', online: true, showing: ['Main', 'Kitchen'] };
const phone = { name: 'Tilez on iPhone', online: true, showing: [] };
const away = { name: 'Old tablet', online: false, showing: [] };
const older = { name: 'Laptop' };

describe('names in a sentence', () => {
    it('joins the last with "and"', () => {
        expect(namesText([])).toBe('');
        expect(namesText(['Kitchen'])).toBe('Kitchen');
        expect(namesText(['Kitchen', 'Hall'])).toBe('Kitchen and Hall');
        expect(namesText(['Kitchen', 'Hall', 'Office'])).toBe('Kitchen, Hall and Office');
    });
});

describe('a browser\'s or app\'s row', () => {
    it('says what it shows while it is online', () => {
        expect(showingText(kitchen)).toBe('Shows Kitchen');
        expect(showingText(hall)).toBe('Shows Main and Kitchen');
        expect(showingText(phone)).toBe('No dashboard open');
    });

    it('says nothing of it offline, or from a hub that does not say', () => {
        expect(showingText(away)).toBeUndefined();
        expect(showingText(older)).toBeUndefined();
    });
});

describe('a dashboard\'s row', () => {
    it('names the browsers and apps that show it, and counts more than two', () => {
        expect(shownOnText([kitchen, hall, phone, away], 'Kitchen')).toBe('shown on Kitchen tablet and Hall');
        expect(shownOnText([kitchen, hall, phone], 'Main')).toBe('shown on Hall');
        expect(shownOnText([kitchen, hall, { ...kitchen, name: 'Office' }], 'Kitchen')).toBe('shown on 3 browsers and apps');
    });

    it('says nothing when none shows it', () => {
        expect(shownOnText([kitchen, away, older], 'Garage')).toBeUndefined();
        expect(shownOnText([{ ...away, showing: ['Garage'] }], 'Garage')).toBeUndefined();
    });
});

describe('the overview\'s row', () => {
    it('says what the browsers and apps online show', () => {
        expect(joinedText([kitchen, phone, away])).toBe('3 joined this hub · Kitchen tablet shows Kitchen');
        expect(joinedText([kitchen, hall])).toBe('2 joined this hub · Kitchen tablet shows Kitchen, Hall shows Main and Kitchen');
        expect(joinedText([kitchen, hall, { ...kitchen, name: 'Office' }])).toBe('3 joined this hub · 3 show a dashboard now');
        expect(joinedText([phone, away])).toBe('2 joined this hub · none shows a dashboard now');
    });

    it('counts them only, from a hub that does not say', () => {
        expect(joinedText([older, older])).toBe('2 joined this hub');
        expect(joinedText([])).toBe('0 joined this hub');
    });
});

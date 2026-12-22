import axios from 'axios';
import { requireEnv } from '../config/env';

const getDistance = async (origin: { lat: number; lng: number; }, destination: { lat: number; lng: number; }) => {
  const apiKey = requireEnv('GOOGLE_MAPS_API_KEY', 'Ride search');
  const url = `https://maps.googleapis.com/maps/api/distancematrix/json?origins=${origin.lat},${origin.lng}&destinations=${destination.lat},${destination.lng}&key=${apiKey}`;
  try {
    const response = await axios.get(url);
    const distanceInMeters = response.data.rows[0].elements[0].distance.value; 
    return distanceInMeters / 1000; // Convert to kilometers
  } catch (error) {
    console.error('Error fetching distance from Google Maps API:', error);
    throw error;
  }
};

export default getDistance;

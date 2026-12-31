import React, { useState } from "react";
import { View, Text, Pressable, StyleSheet } from "react-native";

export default function App() {
  const [items, setItems] = useState(0);
  return (
    <View style={styles.screen}>
      <Text testID="count" style={styles.count}>{"Items: " + items}</Text>
      <Pressable testID="add" style={styles.button} onPress={() => setItems(items + 1)}>
        <Text>Add</Text>
      </Pressable>
      <Pressable testID="remove" style={styles.button} onPress={() => setItems(items - 1)}>
        <Text>Remove</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, paddingTop: 80, paddingHorizontal: 24 },
  count: { fontSize: 28, marginBottom: 24 },
  button: { height: 44, justifyContent: "center", borderWidth: 1, borderRadius: 8, paddingHorizontal: 16, marginBottom: 12 },
});
